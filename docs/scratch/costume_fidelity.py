"""Rerun #26's twenty-costume sample through the current Scratch engine (#43)."""

import argparse
import base64
from hashlib import md5
from importlib.metadata import version
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.request import urlopen
import xml.etree.ElementTree as ET

import numpy as np
import skia
from pydartsnut_scratch.costume import Costume
from pydartsnut_scratch.costume_svg import rasterise_svg
from pydartsnut_scratch.project import Project, Target
from pydartsnut_scratch.renderer import STAGE_HEIGHT, STAGE_WIDTH, UNIT, Renderer

SAMPLE = """
159f0ffd26b4d379e0a166267aaa9c39
1d67c2cd3b1fb150448d60ad48f6bdb1
404913c58ab8524b05c6ae69d0763701
6d024968bc15fe6b032c7a506c51eec4
714d6bc5f567eb4071acec1bb841fc5b
76e088c09c6adda780da2af801b97a3a
79cb7136b350fa28ad60cd039b512d8f
7abf7caa09fead101f167ddba750d124
7c4e6915d31a8d5c6c48fc1e7987c1f4
842030c60f21967e47898bc08e9fb00d
855791d9044c30dbfa04c253dd846d98
8e99d02023290c5b631b951758eae98f
8ea63e7a1005dcc349357b1baf41e8b4
934cb0b84fdfadbb5ceb9a05a28eddfd
adb4ecedcad76d4a9e35460c31a67d0d
c0d316c116ae62c90ec2dea34b8a0115
c9594c1ccbb068e3cbb25c087ca7f30a
d7000270f5bca9bb479545aad1a0c554
e69656d31478cbc6687a2798b411270b
f17a160dead813181620b7b539dc0489
""".split()


def costume_bytes(digest, costumes):
    name = f"{digest}.svg"
    if costumes:
        data = (costumes / name).read_bytes()
    else:
        with urlopen(f"https://assets.scratch.mit.edu/internalapi/asset/{name}/get/", timeout=20) as response:
            data = response.read()
    if md5(data, usedforsecurity=False).hexdigest() != digest:
        raise ValueError(f"Costume bytes do not match the Scratch asset ID {name}")
    return data


def without_element(data, tag):
    root = ET.fromstring(data)
    removed = False
    for parent in root.iter():
        for child in list(parent):
            if child.tag.rsplit("}", 1)[-1] == tag:
                parent.remove(child)
                removed = True
    return ET.tostring(root) if removed else None


def rgba(image):
    return image.toarray(
        colorType=skia.ColorType.kRGBA_8888_ColorType,
        alphaType=skia.AlphaType.kUnpremul_AlphaType,
    )


def browser_images(chrome, cases):
    # SVGs are loaded in image context so scripts and external resources are disabled.
    inputs = [(w, h, base64.b64encode(data).decode()) for w, h, data in cases]
    with TemporaryDirectory() as directory:
        root = Path(directory)
        page = root / "compare.html"
        page.write_text(f"""<!doctype html><meta charset=utf-8><pre id=result></pre><script>
Promise.all({json.dumps(inputs)}.map(async ([w, h, svg]) => {{
  const image = new Image();
  image.src = 'data:image/svg+xml;base64,' + svg;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas.toDataURL().split(',')[1];
}})).then(pngs => result.textContent = JSON.stringify(pngs))
   .catch(error => result.textContent = JSON.stringify(String(error)));
</script>""", encoding="utf-8")
        run = subprocess.run(
            [chrome, "--headless", f"--user-data-dir={root / 'profile'}", "--disable-background-networking",
             "--virtual-time-budget=10000", "--dump-dom", page.as_uri()],
            check=True, capture_output=True, text=True, timeout=30,
        )
        result = json.loads(run.stdout.split('<pre id="result">', 1)[1].split("</pre>", 1)[0])
    if not isinstance(result, list) or len(result) != len(cases):
        raise RuntimeError(f"Chrome did not render every case: {result!r}")
    return [rgba(skia.Image.MakeFromEncoded(base64.b64decode(png))) for png in result]


def delta(a, b):
    def over_white(pixels):
        alpha = pixels[:, :, 3:] / 255
        return pixels[:, :, :3] * alpha + 255 * (1 - alpha)

    return np.abs(over_white(a) - over_white(b)).max(axis=2)


def stage_pixels(renderer):
    renderer.clear_pen()
    black = rgba(renderer.render_stage())
    renderer.pen_surface.getCanvas().clear(skia.ColorWHITE)
    white = rgba(renderer.render_stage())
    return np.stack((black[:, :, :3], white[:, :, :3])).astype(np.int16)


def verify_zero_stroke():
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><g transform="scale(2)"><rect x="2" y="2" width="10" height="10" fill="blue" stroke="red" stroke-width="0"/></g></svg>'
    actual = rgba(rasterise_svg(svg, "zero stroke", {}))
    reference = rgba(rasterise_svg(svg.replace(b'stroke="red"', b'stroke="none"'), "no stroke", {}))
    assert np.any(actual[:, :, 3]) and np.array_equal(actual, reference), "zero-width stroke changed pixels"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chrome", required=True, help="Chrome executable")
    parser.add_argument("--costumes", type=Path, help="Read pre-fetched SVGs from this directory")
    args = parser.parse_args()
    verify_zero_stroke()
    print(f"Engine {version('pydartsnut-scratch')}, Skia {skia.__version__}, "
          f"{subprocess.check_output([args.chrome, '--version'], text=True).strip()}")
    sprite = Target("Costume")
    renderer = Renderer(Project(Target("Stage", is_stage=True), [sprite]))
    blank_stage = stage_pixels(renderer)
    variants = []
    rows = []
    for digest in SAMPLE:
        data = costume_bytes(digest, args.costumes)
        image = rasterise_svg(data, digest[:8], {})
        width, height = image.width(), image.height()
        # Show at authored size unless it would clip on stage.
        sprite.size = min(100, 100 * STAGE_WIDTH / (UNIT * width), 100 * STAGE_HEIGHT / (UNIT * height))
        sprite.costumes = [Costume(digest[:8], image, 1, (width / 2, height / 2))]
        native = stage_pixels(renderer)
        indices = {"full": len(variants)}
        variants.append((width, height, data))
        for tag in ("image", "text"):
            stripped = without_element(data, tag)
            if stripped is not None:
                indices[tag] = len(variants)
                variants.append((width, height, stripped))
        rows.append((digest[:8], sprite.costumes[0], sprite.size, indices, native))

    browser = browser_images(args.chrome, variants)
    print("Costume   Size       Chrome Δ>8  Stage ink  Feature pixels (Blink/engine/stage)")
    failures = []
    for name, costume, size, indices, native in rows:
        image = costume.image
        reference = browser[indices["full"]]
        actual = rgba(image)
        different = (delta(reference, actual) > 8).mean() * 100
        panel_ink = np.count_nonzero((native != blank_stage).any(axis=(0, 3)))
        sprite.size = size
        coverage = []
        for tag in ("image", "text"):
            if tag not in indices:
                continue
            index = indices[tag]
            ablated = rasterise_svg(variants[index][2], f"{name} without {tag}", {})
            blink_ink = np.count_nonzero(delta(reference, browser[index]) > 8)
            engine_ink = np.count_nonzero(delta(actual, rgba(ablated)) > 8)
            sprite.costumes = [Costume(name, ablated, costume.resolution, costume.center)]
            stage_ink = np.count_nonzero((np.abs(native - stage_pixels(renderer)) > 8).any(axis=(0, 3)))
            if blink_ink and not engine_ink:
                failures.append(f"{name}: no {tag} ink")
            if engine_ink and not stage_ink:
                failures.append(f"{name}: {tag} lost on the 128×96 stage")
            coverage.append(f"{tag} {blink_ink}/{engine_ink}/{stage_ink}")
        if not panel_ink:
            failures.append(f"{name}: blank on stage")
        print(f"{name}  {image.width():4}×{image.height():<4}  {different:8.2f}%  {panel_ink:9}  {'; '.join(coverage)}")
    if failures:
        raise SystemExit("\n".join(failures))


if __name__ == "__main__":
    main()
