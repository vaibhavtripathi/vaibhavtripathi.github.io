#!/usr/bin/env python3
"""
admin_server.py — local dev server with a tiny write API for the admin panel.

    python3 admin_server.py            # http://localhost:8000
    python3 admin_server.py 9000       # custom port

Serves the repo like `python3 -m http.server` (no caching) and adds:

    GET    /api/posts              manifest
    GET    /api/posts/<slug>       one post + markdown body
    POST   /api/posts              create  {type,title,slug?,title_html?,status?,date?,pinned?,lede?,body?}
    PUT    /api/posts/<slug>       update  (same fields; slug immutable)
    DELETE /api/posts/<slug>       remove post + generated page, rebuild
    POST   /api/preview            render a post without saving -> HTML
    POST   /api/build              rebuild everything from content/

Every create/update/delete rebuilds the site via site_build.py, so the
public pages on disk are always in sync. Publish with `git push`.
Local-only: never deploy this file's behaviour; GitHub Pages ignores it.
"""
import base64
import json
import os
import re
import sys
from datetime import date
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import site_build as sb

ROOT = sb.ROOT
PERSONAL_HTML = os.path.join(ROOT, "personal", "index.html")
ASSETS_DIR = os.path.join(ROOT, "assets")
ALLOWED_ASSET_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"}
MAX_ASSET_BYTES = 12 * 1024 * 1024
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def list_assets():
    if not os.path.isdir(ASSETS_DIR):
        return []
    out = []
    for name in sorted(os.listdir(ASSETS_DIR)):
        ext = os.path.splitext(name)[1].lower()
        if ext in ALLOWED_ASSET_EXTS and os.path.isfile(os.path.join(ASSETS_DIR, name)):
            out.append(name)
    return out


def clean_asset_filename(raw_name, fallback_ext=".jpg"):
    base = os.path.basename(str(raw_name or "").strip())
    stem, ext = os.path.splitext(base)
    ext = ext.lower() if ext.lower() in ALLOWED_ASSET_EXTS else fallback_ext
    stem = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-") or "image"
    return f"{stem}{ext}"
CHAPTER_FIELDS = ("chapter", "chapter_num", "section", "subsection", "topic", "book_title")
FIELDS = ("title", "title_html", "status", "date", "pinned", "featured", "lede", "tags", "external_url", "external_label") + CHAPTER_FIELDS


class ApiError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


def find(m, slug):
    for p in m["posts"]:
        if p["slug"] == slug:
            return p
    return None


def apply_fields(post, data, allow_empty_title=False):
    for k in FIELDS:
        if k in data:
            post[k] = data[k]
    if post.get("type") not in sb.TYPES:
        allowed = ", ".join(f"'{k}'" for k in sb.TYPES)
        raise ApiError(400, f"type must be one of {allowed}")
    if post["type"] == "chapter":
        for k in CHAPTER_FIELDS:
            post[k] = str(post.get(k) or "").strip()
        parts = [p for p in (post["chapter"], post["section"], post["subsection"], post["topic"]) if p]
        if parts:
            post["title"] = " · ".join(parts)
        elif not str(post.get("title", "")).strip():
            if allow_empty_title:
                post["title"] = "Untitled"
            else:
                raise ApiError(400, "chapter, section, subsection, or topic is required")
    else:
        for k in CHAPTER_FIELDS:
            post.pop(k, None)
        if not str(post.get("title", "")).strip():
            if allow_empty_title:
                post["title"] = "Untitled"
            else:
                raise ApiError(400, "title is required")
    post["status"] = "published" if post.get("status") == "published" else "draft"
    post["pinned"] = bool(post.get("pinned"))
    post["featured"] = bool(post.get("featured"))
    post["date"] = post.get("date") or date.today().isoformat()
    post["title_html"] = post.get("title_html") or ""
    post["lede"] = post.get("lede") or ""
    raw_tags = post.get("tags")
    if isinstance(raw_tags, str):
        tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    elif isinstance(raw_tags, list):
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]
    else:
        tags = []
    if tags:
        post["tags"] = tags
    else:
        post.pop("tags", None)
    ext_url = str(post.get("external_url") or "").strip()
    ext_lbl = str(post.get("external_label") or "").strip()
    if ext_url:
        post["external_url"] = ext_url
        if ext_lbl:
            post["external_label"] = ext_lbl
        else:
            post.pop("external_label", None)
    else:
        post.pop("external_url", None)
        post.pop("external_label", None)
    post["updated"] = date.today().isoformat()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    # ---- plumbing -----------------------------------------------------------
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/"):
            sys.stderr.write("api  %s %s\n" % (self.command, self.path))

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_html(self, text, code=200):
        body = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            raise ApiError(400, "invalid JSON body")

    def route(self):
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            return None
        parts = [p for p in path.split("/") if p]
        return parts[1:]  # drop 'api'

    def api(self, method):
        parts = self.route()
        if parts is None:
            return False
        try:
            handler = getattr(self, f"api_{method}", None)
            if handler is None:
                raise ApiError(405, "method not allowed")
            handler(parts)
        except ApiError as e:
            self.send_json({"error": e.msg}, e.code)
        except Exception as e:  # keep the server alive, surface the error
            self.send_json({"error": f"{type(e).__name__}: {e}"}, 500)
        return True

    # ---- verbs --------------------------------------------------------------
    def do_GET(self):
        if not self.api("get"):
            super().do_GET()

    def do_POST(self):
        self.api("post")

    def do_PUT(self):
        self.api("put")

    def do_DELETE(self):
        self.api("delete")

    def do_OPTIONS(self):
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Allow", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()

    # ---- endpoints ----------------------------------------------------------
    def api_get(self, parts):
        if parts == ["personal"]:
            if not os.path.isfile(PERSONAL_HTML):
                raise ApiError(404, "personal/index.html not found")
            with open(PERSONAL_HTML, encoding="utf-8") as f:
                html_text = f.read()
            return self.send_json({"html": html_text, "assets": list_assets(), "href": "personal/"})
        if parts == ["assets"]:
            return self.send_json({"assets": list_assets()})
        m = sb.load_manifest()
        if parts == ["posts"]:
            return self.send_json(m)
        if len(parts) == 2 and parts[0] == "posts":
            p = find(m, parts[1])
            if not p:
                raise ApiError(404, "no such post")
            out = dict(p)
            out["body"] = sb.read_body(p)
            out["href"] = sb.href_from_home(p)
            return self.send_json(out)
        raise ApiError(404, "unknown endpoint")

    def api_post(self, parts):
        if parts == ["posts"]:
            data = self.read_json()
            m = sb.load_manifest()
            post_type = data.get("type", "essay")
            slug_seed = data.get("title", "")
            if post_type == "chapter":
                ch_parts = [str(data.get(k) or "").strip() for k in ("chapter", "section", "subsection", "topic")]
                slug_seed = " ".join(p for p in ch_parts if p) or slug_seed
            slug = (data.get("slug") or sb.slugify(slug_seed)).strip()
            if not SLUG_RE.match(slug):
                raise ApiError(400, "slug may contain only a-z, 0-9 and single hyphens")
            if find(m, slug):
                raise ApiError(409, f"a post with slug '{slug}' already exists")
            post = {"slug": slug, "type": post_type}
            apply_fields(post, data)
            if post["featured"]:
                for other in m["posts"]:
                    other["featured"] = False
            m["posts"].append(post)
            sb.write_body(post, data.get("body", ""))
            sb.save_manifest(m)
            sb.build(m)
            return self.send_json({"ok": True, "post": post, "href": sb.href_from_home(post)}, 201)

        if parts == ["preview"]:
            data = self.read_json()
            post = {"slug": data.get("slug") or "preview", "type": data.get("type", "essay")}
            apply_fields(post, data, allow_empty_title=True)
            m = sb.load_manifest()
            siblings = sb.by_type(m, post["type"])
            idx = next((i for i, p in enumerate(siblings) if p["slug"] == post["slug"]), len(siblings))
            prev_p = siblings[idx - 1] if idx > 0 else None
            next_p = siblings[idx + 1] if idx + 1 < len(siblings) else None
            return self.send_html(sb.render_post(post, idx + 1, prev_p, next_p, data.get("body", ""), root="/"))

        if parts == ["assets"]:
            data = self.read_json()
            data_url = str(data.get("data_url") or "")
            m = re.match(r"^data:image/([a-zA-Z0-9.+-]+);base64,(.+)$", data_url, flags=re.S)
            if not m:
                raise ApiError(400, "invalid image data URL")
            mime_sub = m.group(1).lower()
            ext_map = {"jpeg": ".jpg", "jpg": ".jpg", "png": ".png", "webp": ".webp", "gif": ".gif", "svg+xml": ".svg"}
            fallback_ext = ext_map.get(mime_sub, ".jpg")
            try:
                raw = base64.b64decode(m.group(2), validate=True)
            except Exception:
                raise ApiError(400, "invalid base64 image data")
            if len(raw) > MAX_ASSET_BYTES:
                raise ApiError(413, "image exceeds 12 MB limit")
            fname = clean_asset_filename(data.get("filename"), fallback_ext)
            os.makedirs(ASSETS_DIR, exist_ok=True)
            with open(os.path.join(ASSETS_DIR, fname), "wb") as f:
                f.write(raw)
            return self.send_json({
                "ok": True,
                "filename": fname,
                "path": f"../assets/{fname}",
                "assets": list_assets(),
            }, 201)

        if parts == ["build"]:
            written = sb.build()
            return self.send_json({"ok": True, "written": [os.path.relpath(w, ROOT) for w in written]})

        raise ApiError(404, "unknown endpoint")

    def api_put(self, parts):
        if parts == ["personal"]:
            data = self.read_json()
            html_text = data.get("html")
            if not isinstance(html_text, str) or "<html" not in html_text or "mg-a4" not in html_text:
                raise ApiError(400, "invalid personal magazine HTML payload")
            os.makedirs(os.path.dirname(PERSONAL_HTML), exist_ok=True)
            tmp_path = PERSONAL_HTML + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                f.write(html_text.rstrip() + "\n")
            os.replace(tmp_path, PERSONAL_HTML)
            return self.send_json({"ok": True, "href": "personal/"})

        if len(parts) == 2 and parts[0] == "posts":
            data = self.read_json()
            m = sb.load_manifest()
            post = find(m, parts[1])
            if not post:
                raise ApiError(404, "no such post")
            new_type = data.get("type", post["type"])
            if new_type != post["type"]:
                # moving between essay/snippet: relocate the markdown + drop old page
                old_md, old_html = sb.md_path(post), sb.html_path(post)
                body = sb.read_body(post)
                for f in (old_md, old_html):
                    if os.path.exists(f):
                        os.remove(f)
                post["type"] = new_type
                sb.write_body(post, body)
            apply_fields(post, data)
            if post["featured"]:
                for other in m["posts"]:
                    if other is not post:
                        other["featured"] = False
            if "body" in data:
                sb.write_body(post, data["body"])
            sb.save_manifest(m)
            sb.build(m)
            return self.send_json({"ok": True, "post": post, "href": sb.href_from_home(post)})
        raise ApiError(404, "unknown endpoint")

    def api_delete(self, parts):
        if len(parts) == 2 and parts[0] == "posts":
            m = sb.load_manifest()
            post = find(m, parts[1])
            if not post:
                raise ApiError(404, "no such post")
            m["posts"] = [p for p in m["posts"] if p["slug"] != post["slug"]]
            for f in (sb.md_path(post), sb.html_path(post)):
                if os.path.exists(f):
                    os.remove(f)
            sb.save_manifest(m)
            sb.build(m)
            return self.send_json({"ok": True})
        raise ApiError(404, "unknown endpoint")


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    os.chdir(ROOT)
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"serving {ROOT}")
    print(f"site     → http://localhost:{port}/")
    print(f"write    → http://localhost:{port}/admin.html#write")
    print(f"personal → http://localhost:{port}/admin.html#personal")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
