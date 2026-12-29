import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { IG_ACCOUNTS } from "@/lib/tunnel";
import { CommentValue, keywordFor, replyToComment } from "@/lib/ig-dm";
import { commentAlreadyHandled } from "@/lib/notion-communautes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 1) Verification du webhook par Meta (une seule fois, a l'abonnement).
export function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (
    p.get("hub.mode") === "subscribe" &&
    process.env.IG_VERIFY_TOKEN &&
    p.get("hub.verify_token") === process.env.IG_VERIFY_TOKEN
  ) {
    return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

function validSignature(raw: string, header: string | null): boolean {
  const secret = process.env.IG_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

async function handleComment(igId: string, v: CommentValue) {
  const kw = keywordFor(igId, v);
  if (!kw) return;
  const { tokenEnv } = IG_ACCOUNTS[igId];
  const token = process.env[tokenEnv];
  if (!token) {
    console.error(`[ig-webhook] ${tokenEnv} manquant`);
    return;
  }
  // La lecture automatique (/api/ig-poll) a pu passer avant.
  if (await commentAlreadyHandled(v.id!)) return;
  await replyToComment(igId, token, v, kw);
}

// 2) Reception des commentaires.
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"))) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  let body: { object?: string; entry?: Array<{ id?: string; changes?: Array<{ field?: string; value?: CommentValue }> }> };
  try {
    body = JSON.parse(raw);
  } catch {
    return new NextResponse("Bad JSON", { status: 400 });
  }

  const jobs: Promise<void>[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field === "comments" && entry.id && change.value) {
        jobs.push(
          handleComment(entry.id, change.value).catch((e) => console.error("[ig-webhook]", e))
        );
      }
    }
  }
  await Promise.all(jobs);

  // Toujours 200 pour que Meta ne renvoie pas l'evenement en boucle.
  return NextResponse.json({ ok: true });
}
