"""Run inside the isolated, single-page synthetic transcription experiment."""
import json
import subprocess
import sys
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
        pdf[0].render(scale=3).to_pil().save(ROOT / "source.png")
    subprocess.run([CLI, "validate", "--help"], check=True, stdout=subprocess.DEVNULL)


def review():
    xml = OUT / "result.musicxml"
    image = OUT / "render.png"
    evidence = OUT / "check.json"
    # Never leave a previous successful rendering after a failed correction.
    for path in (image, evidence):
        path.unlink(missing_ok=True)
    result = subprocess.run([CLI, "validate", xml], capture_output=True, text=True)
    if result.returncode:
        sys.exit((result.stderr or result.stdout)[-1500:])
    validation = json.loads(result.stdout)
    if validation["status"] != "valid-within-coverage":
        sys.exit(str(validation["diagnostics"])[:1500])
    subprocess.run([CLI, "render", xml, "--scope", "system", "--measure", "1",
                    "--output", image], check=True, stdout=subprocess.DEVNULL)
    evidence.write_text(json.dumps({
        "python": sys.version.split()[0],
        "packages": {name: version(name) for name in ("score-cli", "verovio", "resvg-py", "pypdfium2", "pillow")},
        "validation": validation,
    }, indent=2))
    print("Inspect outputs/render.png against source.png.")


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        prepare()
    elif sys.argv[1:] == ["review"]:
        review()
    else:
        sys.exit("Expected prepare or review")
