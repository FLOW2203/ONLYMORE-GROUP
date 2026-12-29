import { NextRequest, NextResponse } from "next/server";
import { IG_ACCOUNTS } from "@/lib/tunnel";
import { isGithubWorkflow } from "@/lib/github-oidc";
import { CommentValue, MetaError, graphBase, keywordFor, replyToComment } from "@/lib/ig-dm";
import { commentAlreadyHandled } from "@/lib/notion-communautes";

// Lecture automatique des commentaires : complete le webhook, que Meta ne declenche
// pour de vrais commentaires qu'avec l'acces avance.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AGE_MS = 48 * 60 * 60 * 1000;
const MAX_DM = 20;
const MAX_ERREURS = 3;

interface Media { id: string; comments_count?: number }
interface Comment extends CommentValue { username?: string; timestamp?: string }

async function get<T>(token: string, path: string): Promise<T[]> {
  const res = await fetch(`${graphBase(token)}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) throw new MetaError("Lecture", res.status, await res.text());
  return ((await res.json()) as { data?: T[] }).data ?? [];
}

async function pollAccount(igId: string) {
  const { handle, tokenEnv } = IG_ACCOUNTS[igId];
  // Bilan sans donnee personnelle : il s'affiche dans les journaux GitHub, qui sont publics.
  const r = { compte: handle, posts: 0, annonces: 0, lus: 0, motsCles: 0, dejaTraites: 0, dm: 0, erreurs: [] as string[] };
  const token = process.env[tokenEnv];
  if (!token) {
    r.erreurs.push("token absent");
    return r;
  }
  try {
    const medias = await get<Media>(token, `${igId}/media?fields=id,comments_count&limit=25`);
    r.posts = medias.length;
    for (const m of medias) {
      if (!m.comments_count) continue;
      r.annonces += m.comments_count;
      const comments = await get<Comment>(token, `${m.id}/comments?fields=id,text,timestamp,username,from&limit=50`);
      r.lus += comments.length;
      for (const c of comments) {
        if (!c.timestamp || Date.now() - Date.parse(c.timestamp) > MAX_AGE_MS) continue;
        const v: CommentValue = {
          id: c.id,
          text: c.text,
          from: { id: c.from?.id, username: c.from?.username ?? c.username },
        };
        const kw = keywordFor(igId, v);
        if (!kw) continue;
        r.motsCles++;
        // Notion injoignable : l'erreur remonte et rien ne part, pour ne jamais ecrire deux fois.
        if (await commentAlreadyHandled(v.id!)) {
          r.dejaTraites++;
          continue;
        }
        if (r.dm >= MAX_DM || r.erreurs.length >= MAX_ERREURS) return r;
        try {
          await replyToComment(igId, token, v, kw);
          r.dm++;
        } catch (e) {
          r.erreurs.push(e instanceof MetaError ? e.message : "envoi impossible");
        }
      }
    }
  } catch (e) {
    console.error("[ig-poll]", handle, e);
    r.erreurs.push(e instanceof MetaError ? e.message : "Notion ou reseau indisponible");
  }
  return r;
}

export async function POST(req: NextRequest) {
  if (!(await isGithubWorkflow(req.headers.get("authorization")))) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const comptes = await Promise.all(Object.keys(IG_ACCOUNTS).map(pollAccount));
  return NextResponse.json({ comptes });
}
