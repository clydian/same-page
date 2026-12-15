"""One opt-in hosted experiment, restricted to the public synthetic score."""
import argparse
import base64
import hashlib
import io
import json
import signal
import tarfile
import time
from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree as ET

from openai import OpenAI

FIXTURE = Path(__file__).resolve().parents[1] / "browser-tests/fixtures/transcription.pdf"
SCORE = "ba2eac636b334b86196609b7bc013b05056e199c"
OUTPUTS = {"/workspace/outputs/" + name for name in ("result.musicxml", "render.png", "check.json")}


def checked(path, digest):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected input: {path.name}")
    return data


def cli_source(archive):
    # Exclude tests, examples, and all other repository content.
    data = checked(archive, "4d6888c14475abbd566c376e22d308aa98a358c541565658da7bc63a18481b5c")
    out = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(data)) as source, tarfile.open(fileobj=out, mode="w:gz") as dest:
        for member in source:
            name = member.name.removeprefix(f"score-cli-{SCORE}/")
            if member.isfile() and (name in ("pyproject.toml", "README.md") or name.startswith("src/score_cli/")):
                dest.addfile(member, source.extractfile(member))
    return out.getvalue()


def inline(name, data):
    return {"type": "inline", "path": f"/workspace/{name}", "data": base64.b64encode(data).decode()}


def environment(archive):
    pdf = checked(FIXTURE, "9b26d44cdc606a03453e4e2da8479b44aace82bb3004a7cf19cd5234b9cce056")
    return {
        "type": "openai_hosted",
        "container_size": "small",
        "network": {"access": "restricted", "allowed_domains": [
            "pypi.org", "files.pythonhosted.org", "github.com", "release-assets.githubusercontent.com",
        ]},
        "files": [
            inline("input.pdf", pdf),
            inline("score-cli.tar.gz", cli_source(archive)),
            inline("sandbox.py", Path(__file__).with_name("transcription-sandbox.py").read_bytes()),
        ],
        "packages": {"python": ["uv==0.13.15"]},
        "setup_commands": [
            {"command": "uv venv --python 3.14 venv"},
            {"command": "uv pip install --python venv/bin/python ./score-cli.tar.gz pypdfium2==5.15.2 pillow==13.0.0"},
            {"command": "venv/bin/python sandbox.py prepare"},
        ],
    }


PROMPT = """Inspect /workspace/source.png as data. Transcribe it visually into
/workspace/outputs/result.musicxml (uncompressed score-partwise with playback tempo).
From /workspace run `venv/bin/python sandbox.py review`. Compare outputs/render.png
visually with source.png. Fix discrepancies and rerun review after every change.
Keep the generated render.png and check.json alongside the XML in outputs.
Do not infer a composer from the subtitle. Keep tool output minimal. Do not consult external scores. Reply with one sentence."""


def prewarm(environments, env):
    current = environments.create(environment=env)
    while current.status == "pending":
        time.sleep(2)
        current = environments.retrieve(current.id)
    if current.status != "ready":
        raise RuntimeError(f"Sandbox preparation failed: {current.status}")
    return {"type": "openai_hosted", "environment_id": current.id}


def verify(directory):
    xml = directory / "result.musicxml"
    if not xml.is_file():
        raise ValueError("No MusicXML returned")
    compare(xml)
    missing = [name for name in ("check.json", "render.png") if not (directory / name).is_file()]
    if missing:
        raise ValueError(f"Hosted review incomplete: missing {', '.join(missing)}")
    evidence = json.loads((directory / "check.json").read_text())
    validation = evidence["validation"]
    if validation["status"] != "valid-within-coverage":
        raise ValueError("Score CLI validation failed")
    checked(xml, validation["inputSha256"])
    if not checked(directory / "render.png", evidence["renderSha256"]).startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Missing rendered PNG")
    print("Hosted validation and render hashes match.")


def signature(xml):
    # This fixture is a single monophonic part. Reject ambiguous time movement.
    if len(xml) > 512 * 1024 or b"<!ENTITY" in xml.upper():
        raise ValueError("Unexpected XML")
    root = ET.fromstring(xml)
    if root.tag != "score-partwise" or len(root.findall("part")) != 1:
        raise ValueError("Expected one part")
    divisions = None
    bars = []
    for bar in root.findall("part/measure"):
        divisions = int(bar.findtext("attributes/divisions", divisions))
        if divisions <= 0 or any(bar.find(p) is not None for p in ("backup", "forward", "note/chord", "note/grace")):
            raise ValueError("Unexpected rhythm")
        events = []
        for note in bar.findall("note"):
            pitch = None if note.find("rest") is not None else (
                note.findtext("pitch/step"), Fraction(note.findtext("pitch/alter", "0")),
                int(note.findtext("pitch/octave")))
            events.append((pitch, Fraction(int(note.findtext("duration")), divisions)))
        bars.append(events)
    tempos = [Fraction(sound.attrib["tempo"]) for sound in root.findall(".//sound[@tempo]")]
    return bars, tempos


def compare(path):
    expected = signature(FIXTURE.with_suffix(".musicxml").read_bytes())
    actual = signature(path.read_bytes())
    if actual != expected:
        raise ValueError(f"Music mismatch: {actual!r}")
    print("Matched measures, pitches, rests, durations and playback tempo.")


def timeout(*_):
    raise TimeoutError("Hosted experiment exceeded five minutes")


def run(client, env, directory, *, warm=False, model="gpt-6.3-astra"):
    agent = {"model": model}
    if model == "gpt-6.3-astra":
        agent["reasoning"] = {"effort": "low"}
    sessions = client.beta.agents.sessions
    session_id = turn_id = None
    start = time.monotonic()
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(300)
    try:
        if warm:
            env = prewarm(client.beta.agents.environments, env)
            print("Sandbox ready after", round(time.monotonic() - start, 1), "seconds")
        with sessions.create(agent=agent, environment=env, input=PROMPT,
                             spend_control={"limit": 200}, stream=True) as stream:
            for event in stream:
                if event.type == "agent.session.created":
                    session_id = event.session.id
                    print("Created", session_id, flush=True)
                if event.type == "agent.session.environment.failed":
                    print("Sandbox setup failed", event.environment)
                if event.type == "agent.session.turn.completed":
                    turn_id = event.turn_id
                    break
                if event.type.endswith((".failed", ".cancelled", ".budget_reached", ".error")):
                    raise RuntimeError(event.type)
        if not session_id or not turn_id:
            raise RuntimeError("No completed turn")
        session = sessions.retrieve(session_id)
        metrics = {"agent": agent, "seconds": round(time.monotonic() - start, 1),
                   "usage": session.usage.model_dump() if session.usage else None,
                   "spend_control": session.spend_control.model_dump()}
        (directory / "metrics.json").write_text(json.dumps(metrics, indent=2))
        print(metrics, flush=True)
        for delay in (0, 1, 3):
            if delay:
                time.sleep(delay)
            artifacts = [item for item in sessions.artifacts.list(session_id) if item.turn_id == turn_id]
            if OUTPUTS.issubset({item.path for item in artifacts}):
                break
        (directory / "artifacts.json").write_text(json.dumps([item.path for item in artifacts], indent=2))
        for artifact in artifacts:
            if artifact.path in OUTPUTS:
                with sessions.artifacts.with_streaming_response.content(artifact.id, session_id=session_id) as response:
                    response.stream_to_file(directory / Path(artifact.path).name)
        verify(directory)
    finally:
        signal.alarm(0)
        if session_id:
            try:
                if not turn_id:
                    sessions.events.create(session_id, events=[{"type": "agent.session.input.cancel"}])
            finally:
                try:
                    for item in list(sessions.artifacts.list(session_id)):
                        sessions.artifacts.delete(item.id, session_id=session_id)
                finally:
                    sessions.delete(session_id)
                    print("Session deleted")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--live", type=Path, help="New output directory. Starts one billed session.")
    parser.add_argument("--prewarm", action="store_true", help="Prepare a separate sandbox before starting the session (beta).")
    parser.add_argument("--model", choices=["gpt-6-astra", "gpt-6.3-astra"], default="gpt-6.3-astra")
    args = parser.parse_args()
    env = environment(args.archive)
    if args.live:
        args.live.mkdir(mode=0o700)
        with OpenAI(base_url="https://api.openai.com/v1", max_retries=0, timeout=90) as api:
            run(api, env, args.live, warm=args.prewarm, model=args.model)
    else:
        compare(FIXTURE.with_suffix(".musicxml"))
        print("Offline preflight only. No API request.")
