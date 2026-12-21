import { randomBytes } from "node:crypto";
import type { Inventory } from "./catalog.js";
import { labels, type Event } from "./runtime.js";
import { version } from "./files.js";

function escape(s: string) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
const prompt =
  "请帮我核对这份销售报表。产品 A 卖出 12 件，单价 50 元。产品 B 卖出 8 件，单价 80 元。报表合计 1,340 元。请列出复算过程和差额。";
export function overview(state: string, inv: Inventory, history: Event[]) {
  const nonce = randomBytes(18).toString("base64");
  const native = inv.skills.filter((s) => s.loading === "native").length;
  const managed = state === "独立托管";
  const active = managed || state === "已启用";
  const conflict = state === "需检查";
  const date = (d: Date) => d.toLocaleString("zh-CN", { hour12: false });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Skill Orchestrator · 本机概览</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f8f5;color:#182f31;font:15px/1.65 "Segoe UI","Microsoft YaHei",sans-serif}
header{background:white;border-bottom:1px solid #e0e6e2}.row,.brand,nav{display:flex;align-items:center;gap:12px}.row{justify-content:space-between;flex-wrap:wrap}
.wrap{max-width:1056px;margin:auto;padding:0 32px}header .row{padding-block:18px}.brand{font:bold 21px "Segoe UI",sans-serif;letter-spacing:-.6px}
small,.muted,footer{font-size:13px;color:#576c6b;font-weight:400;letter-spacing:0}
.tag{display:inline-flex;align-items:center;gap:7px;background:#e5f3ee;border-radius:20px;color:#096557;padding:4px 12px;font-size:13px}.tag:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}.off{background:#f9efdb;color:#855016}
main{padding-top:35px}h1{margin:0;font-size:30px;letter-spacing:-1px}h2{margin:0;font-size:19px}p{margin:5px 0}
.mode{margin:14px 0 20px;padding:13px 17px;border-left:3px solid #328575;background:#e7f2ed;font-size:14px;color:#234f47;overflow-wrap:anywhere}
.intro{background:#123d3b;color:#fff;padding:25px 30px;border-radius:16px;margin:23px 0 28px;position:relative;overflow:hidden}
.intro:after{content:"";position:absolute;right:-118px;top:-140px;width:365px;height:365px;border-radius:47%;transform:rotate(30deg);background:repeating-radial-gradient(ellipse at 64% 72%,transparent 0 10px,#88d7c948 11px 12px);pointer-events:none}
.intro>*{position:relative;z-index:1}.intro p{color:#d6ebe5;max-width:720px;margin:9px 0 18px;line-height:1.8}
button,input{font:inherit;border-radius:8px;border:0;padding:8px 15px}button{cursor:pointer;font-weight:600;background:#b8f2ce;color:#103c35}button:hover{filter:brightness(.95)}
nav{border-bottom:1px solid #d6dfdc;gap:24px}nav button{padding:12px 0;border-radius:0;background:none;color:#546565;border-bottom:3px solid transparent}
nav button[aria-pressed=true]{color:#096857;border-color:currentColor}nav span{font-size:13px;margin-left:5px;font-weight:500}
section{margin:22px auto 0}input{background:white;border:1px solid #cdd9d3;width:245px;max-width:100%;font-size:14px}
.list{border:1px solid #dde5df;background:white;border-radius:14px;margin:15px 0;overflow:hidden}
article{display:grid;grid-template-columns:minmax(155px,25%) 1fr auto;gap:20px;align-items:center;padding:18px 22px;overflow-wrap:anywhere}
article+article{border-top:1px solid #e9ede9}article b{display:block;font-size:16px}article p{margin:0;color:#354f50;font-size:14px}
em{font:13px "Microsoft YaHei",sans-serif;background:#eef4f1;padding:5px 10px;border-radius:6px;color:#23645c}
.empty{padding:25px;text-align:center}footer{margin:30px 0 32px}li{margin:8px 0;overflow-wrap:anywhere}[hidden]{display:none!important}
@media(max-width:670px){.wrap{padding:0 18px}.brand{font-size:18px;gap:7px}.brand small{display:none}h1{font-size:25px}.intro{padding:20px}.intro:after{opacity:.4}article{gap:8px;padding:16px;grid-template-columns:1fr auto}article p{grid-row:2;grid-column:1/-1}nav{gap:15px}nav button{font-size:14px}nav span{margin-left:2px}input{width:100%}}
</style></head><body>
<header><div class="wrap row"><div class="brand"><svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="#126253"/><g fill="#bcf5d4"><circle cx="10" cy="10" r="3"/><circle cx="10" cy="18" r="3"/><circle cx="10" cy="26" r="3"/><circle cx="26" cy="18" r="4"/></g><path d="M10 10Q17 10 18 18Q17 26 10 26M10 18H25" stroke="#bcf5d4" stroke-width="2" fill="none"/></svg>Skill Orchestrator <small>v${version} 公开内测版</small></div>
<span class="tag${active ? "" : " off"}">${managed ? "独立托管" : active ? "兼容模式" : conflict ? "配置需检查" : "原生模式"}</span></div></header>
<div class="wrap"><main><div class="row"><h1>本机概览</h1><small>更新于 ${date(new Date())} · 重新运行 Open.cmd 刷新</small></div>
<div class="mode">${managed ? "Skill Orchestrator 统一检索，按阶段加载正文。脚本、模板和工具由 Codex 按权限使用。运行 Restore-Native.cmd 可恢复原生模式。" : active ? "当前沿用 Codex 原有技能列表设置。运行 Managed.cmd 切换到独立托管，或用 Restore-Native.cmd 恢复原生模式。" : conflict ? "请先核对配置，再切换模式。" : "Skill Orchestrator 已停用。运行 Managed.cmd 启用独立托管，或用 Enable.cmd 启用兼容模式。"} 切换后请重启 Codex 并新建对话。</div>
<div class="intro"><h2>${active ? "直接描述任务，不用记技能名" : conflict ? "请检查集成配置" : "已恢复原生配置"}</h2>
<p>${active ? "在 Codex 新对话里试试下面的任务。完成后运行 Open.cmd，查看这次检索和读取了哪些技能。" : conflict ? "请查看下方体检提示。概览不会修改 Codex 配置。" : "重启 Codex 并打开新对话即可使用原有配置。仍可在这里查看本机技能和过往记录。"}</p>
${active ? '<p id="example">' + prompt + '</p><button id="copy">复制示例任务</button>' : ""}</div>
<nav aria-label="查看内容"><button aria-pressed="true">技能库 <span>${inv.skills.length}</span></button>
<button aria-pressed="false">调用记录 <span>${history.length}</span></button>
<button aria-pressed="false">体检提示 <span>${inv.issues.length}</span></button></nav>
<section><div class="row"><div class="muted">可按阶段读取 ${inv.skills.length - native} 项 · 原生候选 ${native} 项</div>
<input type="search" aria-label="筛选技能" placeholder="搜索名称、来源或用途"></div>
<div class="list">${inv.skills.map((s) => `<article><div><b>${escape(s.name)}</b><small>${escape(s.source)} · ${s.tier === "资源" ? "正文与资源路径" : s.tier === "文本" ? "按需读取" : "原生推荐"}</small></div><p>${escape(s.summary)}</p><em>${labels[s.stage]}</em></article>`).join("")}
<div id="empty" class="empty" ${inv.skills.length ? "hidden" : ""}>没有匹配的技能</div></div>
<p class="muted">本页只显示全局和内置技能。项目技能取决于 Codex 启动服务时所在的目录。阶段由技能声明或关键词推断。原生候选以 Codex 当前会话实际可用的技能为准。${managed ? "插件和系统技能按 Codex 清单核对。若缺失，请查看体检提示。" : ""}</p></section>
<section hidden><p class="muted">最近 200 条本机记录。检索表示候选，读取表示已返回正文，实际执行以 Codex 对话为准。复用已有结果时不重复记录。</p>
<div class="list">${
    history
      .slice()
      .reverse()
      .map(
        (e) =>
          `<article><div><b>${escape(e.name)}</b><small>${date(new Date(e.at))}</small></div><p>${escape(e.reason)}</p><em>${escape(e.action)}</em></article>`,
      )
      .join("") || '<div class="empty">还没有记录。完成一次示例任务后，重新运行 Open.cmd。</div>'
  }</div></section>
<section hidden><p>只读检查目录、技能格式、调用限制和部分可疑文本。发现问题时保留原文件。</p>
${inv.issues.length ? "<ul>" + inv.issues.map((i) => "<li>" + escape(i) + "</li>").join("") + "</ul>" : '<div class="list empty">本次扫描未发现需要处理的项目。</div>'}</section>
</main><footer>本页是本地快照。检索与日志保存在本机，Codex 使用的技能内容会进入模型上下文。请勿分享本页和配置备份。</footer></div>
<script nonce="${nonce}">
const tabs=document.querySelectorAll('nav button');
tabs.forEach((btn,i)=>btn.onclick=()=>{
 tabs.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
 document.querySelectorAll('section').forEach((s,j)=>s.hidden=i!==j);
});
const input=document.querySelector('input');
input.oninput=()=>{let found=0;document.querySelectorAll('section:first-of-type article').forEach(a=>{
 a.hidden=!a.textContent.toLowerCase().includes(input.value.trim().toLowerCase());if(!a.hidden)found++;
});document.querySelector('#empty').hidden=found>0};
const copy=document.querySelector('#copy');
if(copy)copy.onclick=async()=>{const el=document.querySelector('#example');try{await navigator.clipboard.writeText(el.textContent);copy.textContent="已复制，去 Codex 试试"}catch{getSelection().selectAllChildren(el);copy.textContent="已选中，请按 Ctrl+C"}};
</script></body></html>`;
}
