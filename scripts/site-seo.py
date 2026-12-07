#!/usr/bin/env python3
"""Fills in the search tags for the website in website/.

    python3 scripts/site-seo.py                      # structured data only
    python3 scripts/site-seo.py https://your.domain  # plus canonical links, sitemap.xml and robots.txt

Run it again whenever a page's questions change or the site moves to a new address.
Everything it writes sits between <!--seo--> and <!--/seo--> in each page's head.
"""
import datetime, html, json, pathlib, re, sys

SITE = pathlib.Path(__file__).resolve().parent.parent / "website"
BASE = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else None
VERSION = "1.0.0"

def text(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()

def first(pattern, page):
    found = re.search(pattern, page, re.S)
    return html.unescape(found.group(1)).strip() if found else ""

def questions(page):
    pairs = re.findall(r"<details><summary>(.*?)</summary><p>(.*?)</p></details>", page, re.S)
    if not pairs:
        return None
    return {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
        {"@type": "Question", "name": text(q), "acceptedAnswer": {"@type": "Answer", "text": text(a)}} for q, a in pairs]}

def app(link):
    data = {"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "GBox",
            "description": "A free multibox app for Mac and Windows that runs multiple Claude and Codex accounts side by side, each one sealed off from the others.",
            "applicationCategory": "DeveloperApplication", "operatingSystem": "macOS 14 or later, Windows 10 or later",
            "softwareVersion": VERSION, "fileSize": "4.9 MB",
            "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
            "featureList": ["Multiple Claude accounts side by side", "Multiple Claude Code accounts at once",
                            "Multiple Codex and ChatGPT accounts", "Separate sign-in, history and tools per box",
                            "PIN, Touch ID and hidden boxes", "A terminal command per box", "No servers, no tracking"]}
    if link:
        data.update(url=link + "/", downloadUrl=f"{link}/downloads/GBox-{VERSION}.dmg",
                    image=link + "/assets/icon-512.png", screenshot=link + "/assets/shot-preview.jpg")
    return data

def block(path, page):
    home = path.parent == SITE
    up = "" if home else "../"
    where = "" if home else path.parent.name + "/"
    card = (BASE + "/" if BASE else up) + "assets/social-card.jpg"
    lines = []
    if BASE:
        lines += [f'<link rel="canonical" href="{BASE}/{where}">', f'<meta property="og:url" content="{BASE}/{where}">']
    lines += [f'<meta property="og:image" content="{card}">', '<meta property="og:image:width" content="1200">',
              '<meta property="og:image:height" content="630">', f'<meta name="twitter:image" content="{card}">']
    data = []
    if home:
        data.append(app(BASE))
        if BASE:
            data.append({"@context": "https://schema.org", "@type": "WebSite", "name": "GBox", "url": BASE + "/"})
    else:
        day = datetime.date.fromtimestamp(path.stat().st_mtime).isoformat()
        article = {"@context": "https://schema.org", "@type": "TechArticle", "headline": text(first(r"<h1>(.*?)</h1>", page)),
                   "description": first(r'<meta name="description" content="(.*?)">', page), "dateModified": day,
                   "author": {"@type": "Organization", "name": "GBox"}, "publisher": {"@type": "Organization", "name": "GBox"}}
        if BASE:
            article.update(mainEntityOfPage=f"{BASE}/{where}", image=card)
            data.append({"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "GBox", "item": BASE + "/"},
                {"@type": "ListItem", "position": 2, "name": article["headline"], "item": f"{BASE}/{where}"}]})
        data.append(article)
    asked = questions(page)
    if asked:
        data.append(asked)
    for item in data:
        lines.append('<script type="application/ld+json">' + json.dumps(item, ensure_ascii=False).replace("</", "<\\/") + "</script>")
    return "<!--seo-->\n" + "\n".join(lines) + "\n<!--/seo-->"

pages = sorted(SITE.glob("index.html")) + sorted(SITE.glob("*/index.html"))
for path in pages:
    page = path.read_text()
    if "<!--seo-->" not in page:
        print("skipped (no seo marker):", path.relative_to(SITE)); continue
    stamp = path.stat().st_mtime
    fresh = re.sub(r"<!--seo-->.*?<!--/seo-->", lambda _: block(path, page), page, flags=re.S)
    if fresh != page:
        path.write_text(fresh)
    print("tagged:", path.relative_to(SITE))

robots = "User-agent: *\nAllow: /\n"
if BASE:
    rows = []
    for path in pages:
        where = "" if path.parent == SITE else path.parent.name + "/"
        day = datetime.date.fromtimestamp(path.stat().st_mtime).isoformat()
        rows.append(f"  <url><loc>{BASE}/{where}</loc><lastmod>{day}</lastmod></url>")
    (SITE / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                      + "\n".join(rows) + "\n</urlset>\n")
    robots += f"\nSitemap: {BASE}/sitemap.xml\n"
    print("wrote sitemap.xml for", BASE)
else:
    print("no address given: canonical links and sitemap.xml are left out until you run this with your site's address")
(SITE / "robots.txt").write_text(robots)
