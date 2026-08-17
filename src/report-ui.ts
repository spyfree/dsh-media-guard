import type { Context } from "@deepseek-ai/cordis";
import type { GuardReport } from "./domain.js";

export const REPORT_UI_PATH = "/media-guard";
export const REPORT_API_PATH = `${REPORT_UI_PATH}/api/reports`;

export interface StoredGuardReport {
  sequence: number;
  timestamp: number;
  report: GuardReport;
}

export interface ReportTotals {
  requests: number;
  imagesSeen: number;
  compressed: number;
  externalized: number;
  deduplicated: number;
  inputBytes: number;
  outputBytes: number;
}

export interface ReportSnapshot {
  reports: readonly StoredGuardReport[];
  totals: Readonly<ReportTotals>;
}

export interface ReportHistory {
  record(report: GuardReport): void;
  snapshot(): ReportSnapshot;
}

const EMPTY_TOTALS: ReportTotals = {
  requests: 0,
  imagesSeen: 0,
  compressed: 0,
  externalized: 0,
  deduplicated: 0,
  inputBytes: 0,
  outputBytes: 0,
};

class BoundedReportHistory implements ReportHistory {
  private readonly reports: StoredGuardReport[] = [];
  private readonly totals: ReportTotals = { ...EMPTY_TOTALS };
  private sequence = 0;

  constructor(
    private readonly capacity: number,
    private readonly now: () => number,
  ) {}

  record(report: GuardReport): void {
    const entry = { sequence: ++this.sequence, timestamp: this.now(), report };
    this.reports.push(entry);
    if (this.reports.length > this.capacity) this.reports.shift();
    this.totals.requests += 1;
    this.totals.imagesSeen += report.before.blocks;
    this.totals.compressed += report.compressed;
    this.totals.externalized += report.externalized;
    this.totals.deduplicated += report.deduplicated;
    this.totals.inputBytes += report.before.serializedBytes;
    this.totals.outputBytes += report.after.serializedBytes;
  }

  snapshot(): ReportSnapshot {
    return {
      reports: [...this.reports].reverse(),
      totals: { ...this.totals },
    };
  }
}

/** Create an in-memory, metadata-only report history for the dashboard. */
export function createReportHistory(capacity = 100, now: () => number = Date.now): ReportHistory {
  const boundedCapacity = Number.isSafeInteger(capacity) && capacity > 0 ? capacity : 100;
  return new BoundedReportHistory(boundedCapacity, now);
}

export interface ReportHttpRequest {
  method?: string;
  url?: string;
}

export interface ReportHttpResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body?: string): unknown;
}

export type ReportWebHandler = (request: ReportHttpRequest, response: ReportHttpResponse) => void;

interface ReportWebServer {
  register(route: { kind: "prefix"; path: string; handler: ReportWebHandler }): () => void;
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Media Guard report</title>
  <style>
    :root{color-scheme:light dark;font:15px/1.45 ui-sans-serif,system-ui,sans-serif;--bg:#0b1020;--panel:#141b30;--line:#26304d;--text:#edf2ff;--muted:#9ba8c7;--blue:#7094ff;--green:#55d6a5;--amber:#ffc568;--red:#ff7788}
    *{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% 0,#1e2e63 0,transparent 35%),var(--bg);color:var(--text)}main{width:min(1120px,calc(100% - 32px));margin:0 auto;padding:48px 0 64px}header{display:flex;align-items:end;justify-content:space-between;gap:24px;margin-bottom:28px}h1{font-size:clamp(2rem,5vw,3.7rem);letter-spacing:-.055em;margin:0}header p{color:var(--muted);max-width:540px;margin:8px 0 0}.status{display:flex;align-items:center;gap:8px;color:var(--muted);white-space:nowrap}.dot{width:9px;height:9px;border-radius:50%;background:var(--amber);box-shadow:0 0 18px currentColor}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.card,.table-wrap{background:color-mix(in srgb,var(--panel) 92%,transparent);border:1px solid var(--line);border-radius:18px;box-shadow:0 18px 60px #0004}.card{padding:20px}.label{color:var(--muted);font-size:.78rem;text-transform:uppercase;letter-spacing:.11em}.value{font-size:2rem;font-weight:720;letter-spacing:-.04em;margin-top:6px}.wide{grid-column:span 2}.meter{height:8px;background:#090d18;border-radius:99px;overflow:hidden;margin-top:14px}.meter>i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--blue),var(--green));border-radius:inherit;transition:width .35s ease}.section-title{display:flex;align-items:center;justify-content:space-between;margin:36px 2px 12px}.section-title h2{font-size:1.05rem;margin:0}.section-title span{color:var(--muted);font-size:.85rem}.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;min-width:800px}th,td{text-align:left;padding:14px 16px;border-bottom:1px solid var(--line);white-space:nowrap}th{color:var(--muted);font-weight:520;font-size:.78rem;text-transform:uppercase;letter-spacing:.08em}tbody tr:last-child td{border-bottom:0}.pill{display:inline-flex;padding:3px 9px;border-radius:99px;background:#223056;color:#cbd7ff;font-size:.8rem}.pill.green{background:#143b31;color:#8df0ca}.pill.red{background:#4a202a;color:#ffadb7}.empty{text-align:center;color:var(--muted);padding:42px!important}.error{color:var(--red)}@media(max-width:760px){main{padding-top:28px}.grid{grid-template-columns:1fr 1fr}.wide{grid-column:span 2}header{align-items:start;flex-direction:column}}@media(max-width:460px){.grid{grid-template-columns:1fr}.wide{grid-column:span 1}}
  </style>
</head>
<body>
<main>
  <header><div><div class="label">dsh-media-guard</div><h1>Media Guard</h1><p>Live, metadata-only visibility into aggregate image pressure, compression and externalization. Image contents never enter this report.</p></div><div class="status"><span class="dot"></span><span id="status">Connecting</span></div></header>
  <section class="grid" aria-label="Lifetime totals">
    <article class="card"><div class="label">Guarded requests</div><div class="value" id="requests">—</div></article>
    <article class="card"><div class="label">Images seen</div><div class="value" id="images">—</div></article>
    <article class="card"><div class="label">Compressed</div><div class="value" id="compressed">—</div></article>
    <article class="card"><div class="label">Externalized</div><div class="value" id="externalized">—</div></article>
    <article class="card wide"><div class="label">Serialized media saved</div><div class="value" id="saved">—</div><div class="meter"><i id="saved-meter"></i></div></article>
    <article class="card wide"><div class="label">Latest request</div><div class="value" id="latest">Waiting</div><div id="latest-detail" class="label">No reports recorded yet</div></article>
  </section>
  <div class="section-title"><h2>Recent requests</h2><span>Most recent 100 · refreshes every 2 seconds</span></div>
  <div class="table-wrap"><table><thead><tr><th>Time</th><th>Mode</th><th>Pressure</th><th>Images</th><th>Before</th><th>After</th><th>Compressed</th><th>Externalized</th><th>Deduplicated</th></tr></thead><tbody id="reports"><tr><td class="empty" colspan="9">No reports recorded yet</td></tr></tbody></table></div>
</main>
<script>
const api=${JSON.stringify(REPORT_API_PATH)};
const byId=id=>document.getElementById(id);
const bytes=value=>{if(value>=1048576)return (value/1048576).toFixed(1)+' MiB';if(value>=1024)return Math.round(value/1024)+' KiB';return value+' B'};
const pressure=value=>'<span class="pill '+(value==='green'?'green':value==='red'?'red':'')+'">'+value+'</span>';
function render(data){const t=data.totals;byId('requests').textContent=t.requests;byId('images').textContent=t.imagesSeen;byId('compressed').textContent=t.compressed;byId('externalized').textContent=t.externalized;const saved=Math.max(0,t.inputBytes-t.outputBytes);byId('saved').textContent=bytes(saved);byId('saved-meter').style.width=(t.inputBytes===0?0:Math.min(100,saved/t.inputBytes*100))+'%';const latest=data.reports[0];if(latest){const r=latest.report;byId('latest').textContent=r.currentPressure==='green'?'Safe now':r.currentPressure==='yellow'?'Near limit':'Over limit';byId('latest-detail').textContent=r.kept+'/'+r.before.blocks+' kept · '+bytes(r.after.serializedBytes)+' / '+bytes(r.budget.maxSerializedMediaBytes)}const rows=data.reports.map(entry=>{const r=entry.report;return '<tr><td>'+new Date(entry.timestamp).toLocaleTimeString()+'</td><td><span class="pill">'+r.mode+'</span></td><td>'+pressure(r.currentPressure)+'</td><td>'+r.kept+' / '+r.before.blocks+'</td><td>'+bytes(r.before.serializedBytes)+'</td><td>'+bytes(r.after.serializedBytes)+'</td><td>'+r.compressed+'</td><td>'+r.externalized+'</td><td>'+r.deduplicated+'</td></tr>'}).join('');byId('reports').innerHTML=rows||'<tr><td class="empty" colspan="9">No reports recorded yet</td></tr>';byId('status').textContent='Live';byId('status').className=''}
async function refresh(){try{const response=await fetch(api,{cache:'no-store'});if(!response.ok)throw new Error('HTTP '+response.status);render(await response.json())}catch(error){byId('status').textContent='Report unavailable';byId('status').className='error'}}
refresh();setInterval(refresh,2000);
</script>
</body>
</html>`;

const COMMON_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

/** Build the read-only HTTP handler registered on DSH's optional web server. */
export function createReportWebHandler(history: ReportHistory): ReportWebHandler {
  return (request, response) => {
    if (request.method !== "GET") {
      response.writeHead(405, { ...COMMON_HEADERS, allow: "GET" });
      response.end();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      response.writeHead(400, COMMON_HEADERS);
      response.end();
      return;
    }
    if (pathname === REPORT_UI_PATH || pathname === `${REPORT_UI_PATH}/`) {
      response.writeHead(200, {
        ...COMMON_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      });
      response.end(DASHBOARD_HTML);
      return;
    }
    if (pathname === REPORT_API_PATH) {
      response.writeHead(200, {
        ...COMMON_HEADERS,
        "content-type": "application/json; charset=utf-8",
      });
      response.end(JSON.stringify(history.snapshot()));
      return;
    }
    response.writeHead(404, COMMON_HEADERS);
    response.end();
  };
}

/** Register the dashboard whenever the optional DSH webServer service exists. */
export function installReportUi(ctx: Context, history: ReportHistory): void {
  ctx.inject(["webServer"], (httpContext) => {
    const webServer = httpContext.get("webServer") as ReportWebServer;
    httpContext.effect(
      () =>
        webServer.register({
          kind: "prefix",
          path: REPORT_UI_PATH,
          handler: createReportWebHandler(history),
        }),
      "media-guard: report UI",
    );
  });
}
