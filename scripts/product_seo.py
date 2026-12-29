"""Public product metadata only. Never inspect a Candidate, Job, résumé or user state."""
from pathlib import Path
import json,re
ORIGIN='https://ariadne.kai-nex.com/'
TITLE='Ariadne · 衡 — 看懂经历，理解岗位'
DESCRIPTION='结合个人资料与目标岗位，整理来源、讨论已有依据与待补信息。支持网页版和本地 Skill，模型建议由你审阅并明确保存。'
def apply_product_seo(pages, previous_pages=None):
 # Retain only exact, public Google ownership proofs from a verified prior export.
 # Proof bytes live in the private deployment snapshot, outside public source Git.
 if previous_pages:
  for proof in Path(previous_pages).glob("google*.html"):
   if re.fullmatch(r"google[0-9a-f]+\.html", proof.name) and proof.read_text() == "google-site-verification: " + proof.name:
    (Path(pages) / proof.name).write_bytes(proof.read_bytes())
 pages=Path(pages);(pages/'406e4d3517fc4cbfb963d66c1e99de7a.txt').write_text('406e4d3517fc4cbfb963d66c1e99de7a');p=pages/'index.html';text=p.read_text()
 text=re.sub(r'<title>.*?</title>','<title>'+TITLE+'</title>',text,count=1,flags=re.S)
 text=re.sub(r'<meta name="description" content="[^"]*"\s*/?>','<meta name="description" content="'+DESCRIPTION+'" />',text,count=1)
 graph={'@context':'https://schema.org','@graph':[{'@type':'WebSite','@id':ORIGIN+'#website','name':'Ariadne','alternateName':'衡','url':ORIGIN,'inLanguage':['zh-CN','en']},{'@type':'WebApplication','@id':ORIGIN+'#application','name':'Ariadne','alternateName':'衡','url':ORIGIN,'description':DESCRIPTION,'applicationCategory':'BusinessApplication','operatingSystem':'Web, macOS','inLanguage':['zh-CN','en'],'sameAs':['https://github.com/orocoa/Ariadne'],'isPartOf':{'@id':ORIGIN+'#website'}}]}
 if 'data-public-product-seo' not in text:text=text.replace('</head>','<meta name="robots" content="index,follow" /><script type="application/ld+json" data-public-product-seo>'+json.dumps(graph,ensure_ascii=False).replace('<','\\u003c')+'</script>\n</head>')
 fallback='<noscript data-public-product-description><main><h1>Ariadne · 衡</h1><p>'+DESCRIPTION+'</p><p>个人资料和职位材料分别维护，原始文件与来源保留。AI 建议经人工审阅和明确保存后才更新确认内容；不自动投递职位。网页与本地 Skill 的资料分别保存。</p><p lang="en">Ariadne is a source-preserving career workspace. Organize personal materials and target roles, discuss the evidence with your own model connection, then review and explicitly save changes.</p><p><a href="/install.html">安装本地 Skill</a> · <a href="https://github.com/orocoa/Ariadne">项目与使用说明</a></p></main></noscript>'
 if 'data-public-product-description' not in text:text=text.replace('</body>',fallback+'\n</body>')
 p.write_text(text)
 (pages/'robots.txt').write_text('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /healthz\nDisallow: /downloads/\n\nSitemap: '+ORIGIN+'sitemap.xml\n')
 (pages/'sitemap.xml').write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>'+ORIGIN+'</loc></url></urlset>\n')
 headers=pages/'_headers';h=headers.read_text();marker='# Public product SEO: app documents and API responses are not search entries.'
 if marker not in h:
  paths=['/api/*','/downloads/*','/healthz']+['/'+p.name for p in pages.glob('*.html') if p.name not in ['index.html','install.html']]
  h+='\n'+marker+'\n'+''.join(path+'\n  X-Robots-Tag: noindex, nofollow, noarchive\n\n' for path in paths);headers.write_text(h)

 # Withdrawn explanation routes must never reappear via stale CDN assets.
 # Keep the pre-existing Chinese /about.html page and every app route unchanged.
 redirects=pages/'_redirects';old=redirects.read_text() if redirects.exists() else ''
 marker='# Retired unapproved SEO pages: return to the original application.'
 if marker not in old:
  redirects.write_text(old+'\n'+marker+'\n/en/about / 302\n/en/about/* / 302\n/guides/materials-and-roles / 302\n/guides/materials-and-roles/* / 302\n/en/guides/materials-and-roles / 302\n/en/guides/materials-and-roles/* / 302\n/about/index.html /about/ 302\n')
