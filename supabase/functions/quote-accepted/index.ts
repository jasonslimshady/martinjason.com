// quote-accepted — fired by the DB trigger on INSERT into quote_acceptances.
// Sends (1) a notification to Jason and (2) a confirmation to the client via Resend.
//
// Security: the request only carries the row id. The function re-reads the row
// with the service role and claims it via notified_at, so a forged or repeated
// call can never send mail for a row twice or with made-up content.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";

const FROM = "Jason Martin <angebote@hello.martinjason.com>";
const OWNER = "jasonmartinde@gmail.com";
const REPLY_TO = "info@martinjason.com";
const MAX_CLIENT_MAILS_PER_HOUR = 5; // guards against abuse of the public insert

const db = (path: string, init: RequestInit = {}) =>
  fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const eur = (n: unknown) => Number(n || 0).toLocaleString("de-DE") + " €";

type Row = {
  id: string; quote_ref: string; selection: { lines?: [string, number][] } & Record<string, unknown>;
  total_once: number; total_quarter: number; name: string; role: string | null; email: string;
  accepted_at: string; signature: string | null;
};

// Unterschrift (data-URL) als Inline-Bild + Anhang für Resend
function signatureParts(r: Row) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(r.signature ?? "");
  if (!m) return { html: "", attachments: [] as Record<string, string>[] };
  return {
    html: `<p style="margin:18px 0 4px"><b>Unterschrift</b></p><img src="cid:unterschrift" alt="Unterschrift" width="300" style="display:block;border:1px solid #e4dccf;border-radius:8px;background:#fff">`,
    attachments: [{ filename: "unterschrift.png", content: m[1], content_id: "unterschrift" }],
  };
}

async function send(payload: Record<string, unknown>) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Resend ${res.status}: ${body}`);
  return body;
}

function linesTable(r: Row) {
  const lines = Array.isArray(r.selection?.lines) ? r.selection.lines : [];
  const rows = lines.map(([t, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;border-bottom:1px solid #e4dccf">${esc(t)}</td><td style="padding:6px 0;border-bottom:1px solid #e4dccf;text-align:right;white-space:nowrap">${eur(v)}</td></tr>`
  ).join("");
  const text = lines.map(([t, v]) => `- ${t}: ${eur(v)}`).join("\n");
  return { html: `<table style="border-collapse:collapse;width:100%;max-width:520px">${rows}</table>`, text };
}

const betreuung = (r: Row) => {
  const h = Number(r.selection?.stunden) || 0;
  if (Number(r.total_quarter) > 0) {
    return h ? `${h} Std. pro Quartal à ${eur(Number(r.total_quarter) / h)} = ${eur(r.total_quarter)} pro Quartal` : `${eur(r.total_quarter)} pro Quartal`;
  }
  return "nach Bedarf (60 € pro Stunde)";
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!RESEND_API_KEY) return new Response("RESEND_API_KEY missing", { status: 500 });

  let id: string | undefined;
  try { id = (await req.json())?.record?.id; } catch { /* ignore */ }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return new Response("Bad request", { status: 400 });

  // Claim the row atomically: only the first call for an un-notified row wins.
  const claim = await db(
    `quote_acceptances?id=eq.${id}&notified_at=is.null`,
    { method: "PATCH", body: JSON.stringify({ notified_at: new Date().toISOString() }) },
  );
  const claimed: Row[] = claim.ok ? await claim.json() : [];
  if (!claimed.length) return new Response("Nothing to do", { status: 200 });
  const r = claimed[0];

  const { html: tHtml, text: tText } = linesTable(r);
  const sig = signatureParts(r);
  const results: Record<string, string> = {};

  // 1) Notification to Jason
  try {
    await send({
      from: FROM,
      to: [OWNER],
      reply_to: r.email,
      subject: `Angebot angenommen: ${r.quote_ref}`,
      html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1c1a17">
        <h2 style="font-family:Georgia,serif;font-weight:400">Angebot ${esc(r.quote_ref)} angenommen</h2>
        <p><b>Name:</b> ${esc(r.name)}<br><b>Rolle:</b> ${esc(r.role || "–")}<br><b>E-Mail:</b> ${esc(r.email)}<br><b>Zeitpunkt:</b> ${esc(new Date(r.accepted_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" }))}</p>
        ${tHtml}
        <p style="margin-top:14px"><b>Summe einmalig:</b> ${eur(r.total_once)} netto<br><b>Betreuung:</b> ${betreuung(r)}</p>
        ${sig.html}
      </div>`,
      attachments: sig.attachments,
      text: `Angebot ${r.quote_ref} angenommen\n\nName: ${r.name}\nRolle: ${r.role || "–"}\nE-Mail: ${r.email}\n\n${tText}\n\nSumme einmalig: ${eur(r.total_once)} netto\nBetreuung: ${betreuung(r)}`,
    });
    results.owner = "sent";
  } catch (e) { results.owner = String(e); }

  // 2) Confirmation to the client (rate-limited against abuse of the public form)
  try {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const recent = await db(`quote_acceptances?select=id&accepted_at=gte.${since}`, { headers: { Prefer: "count=exact" } });
    const count = Number(recent.headers.get("content-range")?.split("/")[1] ?? 0);
    if (count > MAX_CLIENT_MAILS_PER_HOUR) {
      results.client = "skipped (rate limit)";
    } else {
      const first = esc(r.name.split(" ")[0]);
      await send({
        from: FROM,
        to: [r.email],
        reply_to: REPLY_TO,
        subject: `Deine Beauftragung: Angebot ${r.quote_ref}`,
        html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.55;color:#1c1a17">
          <p>Hallo ${first},</p>
          <p>danke für Deine Beauftragung! Hier ist Deine Auswahl zum Angebot ${esc(r.quote_ref)}:</p>
          ${tHtml}
          <p style="margin-top:14px"><b>Summe einmalig:</b> ${eur(r.total_once)} netto<br><b>Betreuung:</b> ${betreuung(r)}</p>
          ${sig.html}
          <p>Ich melde mich innerhalb von 24 Stunden mit der Anzahlungsrechnung.</p>
          <p>Bei Fragen antworte einfach auf diese E-Mail.</p>
          <p>Viele Grüße<br>Jason Martin</p>
        </div>`,
        attachments: sig.attachments,
        text: `Hallo ${r.name.split(" ")[0]},\n\ndanke für Deine Beauftragung! Hier ist Deine Auswahl zum Angebot ${r.quote_ref}:\n\n${tText}\n\nSumme einmalig: ${eur(r.total_once)} netto\nBetreuung: ${betreuung(r)}\n\nIch melde mich innerhalb von 24 Stunden mit der Anzahlungsrechnung.\n\nBei Fragen antworte einfach auf diese E-Mail.\n\nViele Grüße\nJason Martin`,
      });
      results.client = "sent";
    }
  } catch (e) { results.client = String(e); }

  console.log(JSON.stringify({ id, quote_ref: r.quote_ref, ...results }));
  return new Response(JSON.stringify(results), { headers: { "Content-Type": "application/json" } });
});
