"""Run inside the isolated, single-page synthetic transcription experiment."""
import hashlib
import json
import subprocess
import sys
import tempfile
from importlib.metadata import version
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "outputs"
CLI = ROOT / "venv/bin/score-cli"


def prepare():
    import pypdfium2

    OUT.mkdir(exist_ok=True)
    with pypdfium2.PdfDocument(str(ROOT / "input.pdf")) as pdf:
        if len(pdf) != 1:
            raise ValueError("This benchmark expects one page")
        page = pdf[0]
        page.render(scale=1200 / page.get_width()).to_pil().save(ROOT / "source.png")
    subprocess.run([CLI, "validate", "--help"], check=True, stdout=subprocess.DEVNULL)


def command(*args):
    result = subprocess.run([CLI, *args], capture_output=True, text=True)
    try:
        report = json.loads(result.stdout)
    except json.JSONDecodeError:
        sys.exit((result.stderr or result.stdout)[-800:] or "Missing Score CLI output")
    if result.returncode:
        sys.exit(str(report.get("diagnostics") or report)[:800])
    return report


def review():
    xml = OUT / "result.musicxml"
    image = OUT / "render.png"
    evidence = OUT / "check.json"
    # Never leave a previous successful rendering after a failed correction.
    for path in (image, evidence):
        path.unlink(missing_ok=True)
    from PIL import Image

    validation = command("validate", xml)
    if validation["status"] != "valid-within-coverage":
        sys.exit(str(validation["diagnostics"])[:800])
    numbers = command("outline", xml)["measureNumbers"]
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp) / "score"
        render = command("render", xml, "--from-measure", numbers[0],
                         "--to-measure", numbers[-1], "--output", folder)
        if render["selectedMeasures"] != numbers or len(render["images"]) != 1:
            sys.exit("Expected a complete single-page rendering.")
        with Image.open(folder / render["images"][0]["path"]) as page:
            page.thumbnail((1200, 1600))
            page.save(image)
    evidence.write_text(json.dumps({
        "python": sys.version.split()[0],
        "packages": {name: version(name) for name in ("score-cli", "verovio", "resvg-py", "pypdfium2", "pillow")},
        "validation": validation,
        "measures": numbers,
        "renderSha256": hashlib.sha256(image.read_bytes()).hexdigest(),
    }, indent=2))
    print("Inspect outputs/render.png against source.png.")


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        prepare()
    elif sys.argv[1:] == ["review"]:
        review()
    else:
        sys.exit("Expected prepare or review")
