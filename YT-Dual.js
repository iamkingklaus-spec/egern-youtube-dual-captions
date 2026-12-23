/*
 * YT-Dual for Egern. Adapted from the YouTube caption pairing workflow
 * in yt-dual-subs-edge 3.7.1 (inject.js and content.js).
 * MIT License
 * Copyright (c) 2026 Gythiro
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const LIMIT = 3 * 1024 * 1024;
const MARKER = "X-YT-Dual-Companion";
function log(msg) {
  if (typeof console !== "undefined") console.log("[YT-Dual] " + msg);
}
function companion(req) {
  if (req.method !== "GET" || req.headers.get(MARKER)) return;
  const match = /^(https:\/\/(?:www|m)\.youtube\.com\/api\/timedtext\?)([^#\s]+)$/.exec(req.url);
  if (!match) return;
  // Keep all other parameters byte-for-byte, including format and timing.
  const parts = match[2].split("&");
  const get = key => {
    const items = parts.filter(x => x.startsWith(key + "="));
    if (items.length > 1) throw Error("duplicate parameter");
    return items.length ? decodeURIComponent(items[0].slice(key.length + 1)) : "";
  };
  const lang = get("lang"), translated = get("tlang");
  if (!get("v") || !lang || /^(zh|cmn|yue)(-|$)/i.test(lang) ||
      get("subtype") || get("type") === "list" || get("live") === "1") return;
  if (translated && !/^zh(?:-|$)/i.test(translated)) return;
  const query = parts.filter(x => !x.startsWith("tlang="));
  if (!translated) query.push("tlang=zh-Hans");
  return {url:match[1] + query.join("&"), reverse:!!translated};
}
function clean(s) {
  return s.replace(/\s+/g, " ").replace(/(^|\s)>{2,}\s*/g, "$1").trim();
}
function decodeText(s) {
  const names = {amp:"&",gt:">",lt:"<",quot:'"',apos:"'",nbsp:" "};
  return clean(s.replace(/<br\s*\/?>/gi," ").replace(/<[^>]*>/g,"")
    .replace(/&(amp|gt|lt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (token,k) => {
      if (k[0]!=="#") return names[k.toLowerCase()] || token;
      const n = /^#x/i.test(k) ? parseInt(k.slice(2),16) : Number(k.slice(1));
      return n >= 32 && n <= 0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n) : " ";
    }));
}
function escapeText(s) {
  return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}
function parse(text) {
  if (!text || text.length>LIMIT || /[\u0000\ufffd]/.test(text)) return;
  const raw = text.trimStart();
  const cues = [];
  function add(start, value, write) {
    if (Number.isFinite(start) && start>=0 && value) cues.push({start,value,write});
  }
  if (raw[0]==="{") {
    const obj=JSON.parse(raw);
    if (!Array.isArray(obj.events)) return;
    for (const ev of obj.events) {
      if (!ev || !Array.isArray(ev.segs)) continue;
      const value=clean(ev.segs.map(s=>s && typeof s.utf8==="string" ? s.utf8 : "").join(""));
      add(ev.tStartMs,value,(a,b)=>{
        ev.segs=[{utf8:a+"\n"+b}];
      });
    }
    return {cues, render:()=>JSON.stringify(obj)};
  }
  if (/^WEBVTT(?:\s|$)/.test(raw)) {
    const blocks=raw.replace(/\r\n?/g,"\n").split(/\n{2,}/);
    blocks.forEach((block,i)=>{
      const lines=block.split("\n");
      const j=lines[0].includes("-->")?0:1;
      const m=/^(?:(\d+):)?(\d\d):(\d\d)\.(\d{3})\s+-->/.exec(lines[j]||"");
      if (!m || /^NOTE/.test(lines[0])) return;
      const start=(Number(m[1]||0)*3600+Number(m[2])*60+Number(m[3]))*1000+Number(m[4]);
      add(start,decodeText(lines.slice(j+1).join(" ")),(a,b)=>{
        blocks[i]=lines.slice(0,j+1).join("\n")+"\n"+escapeText(a)+"\n"+escapeText(b)+(block.endsWith("\n")?"\n":"");
      });
    });
    return {cues,render:()=>blocks.join("\n\n")};
  }
  if (!/^(?:<\?xml[^>]*>\s*)?<(?:timedtext|transcript)\b/i.test(raw) ||
      /<!DOCTYPE|<!\[CDATA\[/.test(raw)) return;
  const re=/<(p|text)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  const changes=[];
  let m;
  while ((m=re.exec(text))) {
    const [full,tag,attrs,inner]=m;
    const time=/\s(t|start)\s*=\s*["'](\d+(?:\.\d+)?)["']/.exec(attrs);
    if (!time || /\/\s*$/.test(attrs) || /<(?:p|text)\b/.test(inner)) continue;
    const left=m.index+full.indexOf(">")+1, right=left+inner.length;
    add(Number(time[2])*(time[1]==="start"?1000:1),decodeText(inner),(a,b)=>{
      const lines=escapeText(a)+"&#xA;"+escapeText(b);
      changes.push({left,right,out:tag==="p" && /<s\b/.test(inner)?"<s>"+lines+"</s>":lines});
    });
  }
  return {cues,render:()=>{
    let pos=0; const pieces=[];
    for (const c of changes) {
      pieces.push(text.slice(pos,c.left),c.out);
      pos=c.right;
    }
    return pieces.join("")+text.slice(pos);
  }};
}
// Align on actual start times. A missing segment never shifts the rest of the track.
function pair(base, other, reverse) {
  const a=base.cues, b=other.cues;
  if (!a.length || !b.length || a.length>20000 || b.length>20000) return;
  for (const list of [a,b]) {
    if (list.some((q,i)=>i>0 && q.start<list[i-1].start)) return;
  }
  let j=0, hits=0, changed=0;
  for (let i=0;i<a.length && j<b.length;i++) {
    const q=a[i], delta=x=>Math.abs(x.start-q.start);
    while (j+1<b.length && delta(b[j+1])<delta(b[j])) j++;
    const next=a[i+1];
    if (delta(b[j])>300 || (next && Math.abs(next.start-b[j].start)<delta(b[j]))) continue;
    const r=b[j++];
    hits++;
    const top=reverse?r.value:q.value, bottom=reverse?q.value:r.value;
    if (top===bottom || top.includes(bottom) || bottom.includes(top) ||
        (/[\u4e00-\u9fff]/.test(top) && /[a-z]{3}/i.test(top))) continue;
    q.write(top,bottom);
    changed++;
  }
  if (changed && hits>=a.length*0.6) return {body:base.render(),changed};
}
export default async function(ctx) {
  let original;
  try {
    const peer=companion(ctx.request);
    if (!peer || ctx.response.status!==200) return;
    const type=ctx.response.headers.get("content-type")||"";
    if (/protobuf|octet-stream|html|image|video/i.test(type) ||
        Number(ctx.response.headers.get("content-length"))>LIMIT) return;
    original=await ctx.response.text();
    const base=parse(original);
    if (!base || !base.cues.length) {
      log("未识别字幕，保留原响应");
      return {body:original};
    }
    const headers={[MARKER]:"1"};
    for (const key of ["User-Agent","Accept","Accept-Language","X-YouTube-Client-Name","X-YouTube-Client-Version"]) {
      const value=ctx.request.headers.get(key);
      if (value) headers[key]=value;
    }
    const res=await ctx.http.get(peer.url,{headers,timeout:3800,credentials:"omit",redirect:"error"});
    if (res.status!==200 || Number(res.headers.get("content-length"))>LIMIT) {
      log("第二轨不可用 HTTP "+res.status);
      return {body:original};
    }
    const other=parse(await res.text());
    const result=other && pair(base,other,peer.reverse);
    if (!result || result.body.length>LIMIT*2) {
      log("第二轨为空、重复或时间不匹配，保留原字幕");
      return {body:original};
    }
    log("已合并 "+result.changed+" 条字幕");
    return {body:result.body};
  } catch (_) {
    log("读取或合并失败，保留原字幕");
    if (original!==undefined) return {body:original};
  }
}
