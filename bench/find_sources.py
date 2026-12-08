"""Search YouTube for lectures that have human-made (non-auto) subtitles in the target language.

Usage: python find_sources.py <lang> <query> [<query> ...]
Prints candidates: id, duration, license, channel, title.
"""
import sys
import yt_dlp

lang = sys.argv[1]
queries = sys.argv[2:]

opts = {"quiet": True, "skip_download": True, "noplaylist": True, "ignoreerrors": True, "no_warnings": True}
seen = set()
with yt_dlp.YoutubeDL(opts) as ydl:
    for q in queries:
        res = ydl.extract_info(f"ytsearch12:{q}", download=False)
        for e in (res or {}).get("entries") or []:
            if not e or e["id"] in seen:
                continue
            seen.add(e["id"])
            subs = e.get("subtitles") or {}
            manual = [k for k in subs if k == lang or k.startswith(lang + "-")]
            dur = e.get("duration") or 0
            if manual and dur >= 8 * 60:
                print(f"{e['id']}\t{dur // 60}m\t{e.get('license') or '-'}\t{e.get('channel')}\t{e.get('title')}\t{manual}", flush=True)
