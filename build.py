"""Build the two single-file releases from the playable HTML source."""
import base64
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ART = ROOT / "images"


def make_attack_strip():
    """Remove only near-black background connected to the border of each frame."""
    from PIL import Image, ImageDraw, ImageFilter
    import io

    frames = []
    for at in (0.65, 0.86, 1.04, 1.18, 1.35, 1.54, 1.78, 2.05):
        raw = subprocess.check_output([
            "ffmpeg", "-loglevel", "error", "-ss", str(at), "-i", str(ART / "attackanimation.mp4"),
            "-frames:v", "1", "-vf", "scale=180:320", "-f", "image2pipe", "-vcodec", "png", "-"
        ])
        frame = Image.open(io.BytesIO(raw)).convert("RGB")
        r, g, b = frame.split()
        from PIL import ImageChops
        light = ImageChops.lighter(ImageChops.lighter(r, g), b)
        mask = light.point(lambda v: 255 if v > 16 else 0)
        for point in [(x, y) for x in range(frame.width) for y in (0, frame.height - 1)] + [
            (x, y) for y in range(frame.height) for x in (0, frame.width - 1)
        ]:
            if mask.getpixel(point) == 0:
                ImageDraw.floodfill(mask, point, 128)
        frame.putalpha(mask.point(lambda v: 0 if v == 128 else 255).filter(ImageFilter.GaussianBlur(0.45)))
        frames.append(frame)
    strip = Image.new("RGBA", (180 * len(frames), 320))
    for i, frame in enumerate(frames):
        strip.paste(frame, (180 * i, 0))
    strip.save(ART / "attack_strip.webp", quality=88, method=6)


def main():
    strip = ART / "attack_strip.webp"
    if not strip.exists() or strip.stat().st_mtime < (ART / "attackanimation.mp4").stat().st_mtime:
        make_attack_strip()
    html = (ROOT / "game.html").read_text(encoding="utf-8")
    script = (ROOT / "rhythm.js").read_text(encoding="utf-8")
    chart = json.loads((ROOT / "audio/beatmap.json").read_text(encoding="utf-8-sig"))
    html = html.replace('<script id="chart" type="application/json"></script>',
                        '<script id="chart" type="application/json">' + json.dumps(chart) + '</script>')
    html = html.replace('<script src="rhythm.js"></script>', '<script>\n' + script + '\n</script>')
    for name in ["bg_rhythm_main.png", "char_player_main.png", "mouth_open.png", "mouth_closed.png",
                 "obstacle_normal.png", "attack_strip.webp", "game_music_25s.mp3"]:
        path = ("audio/" if name.endswith(".mp3") else "images/") + name
        assert html.count('src="' + path + '"') == 1, path
        encoded = base64.b64encode((ROOT / path).read_bytes()).decode("ascii")
        mime = {".webp": "image/webp", ".png": "image/png", ".mp3": "audio/mpeg"}[Path(name).suffix]
        html = html.replace('src="'+path+'"', 'src="data:' + mime + ';base64,' + encoded + '"')
    for name in ("game_standalone.html", "index.html"):
        (ROOT / name).write_bytes(html.encode("utf-8"))
    print(f"Built two identical HTML files ({len(html.encode('utf-8')):,} bytes each)")


if __name__ == "__main__":
    main()
