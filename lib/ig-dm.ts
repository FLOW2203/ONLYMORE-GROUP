import { IG_ACCOUNTS, KEYWORDS, detectKeyword, dmText } from "@/lib/tunnel";
import { createContact } from "@/lib/notion-communautes";

const VERSION = process.env.IG_GRAPH_VERSION || "v23.0";

export interface CommentValue {
  id?: string;
  text?: string;
  from?: { id?: string; username?: string };
}

// Token « EAA… » (utilisateur systeme) -> graph.facebook.com ; token « IG… » -> graph.instagram.com.
export function graphBase(token: string): string {
  return token.startsWith("EAA")
    ? `https://graph.facebook.com/${VERSION}`
    : `https://graph.instagram.com/${VERSION}`;
}

// Erreur Meta reduite a son statut et ses codes : ni token, ni pseudo, ni texte.
export class MetaError extends Error {
  constructor(step: string, status: number, body: string) {
    let codes = "";
    try {
      const e = JSON.parse(body).error ?? {};
      codes = ` code=${e.code ?? "?"} sous-code=${e.error_subcode ?? "-"} type=${e.type ?? "-"}`;
    } catch {
      // Reponse non JSON : le statut suffit.
    }
    super(`${step} ${status}${codes}`);
  }
}

async function sendPrivateReply(igId: string, token: string, commentId: string, message: string) {
  const body = JSON.stringify({ recipient: { comment_id: commentId }, message: { text: message } });
  let last: MetaError | null = null;
  // 1er essai : /{ig-user-id}/messages ; repli : /me/messages.
  for (const path of [`${igId}/messages`, "me/messages"]) {
    const res = await fetch(`${graphBase(token)}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
      cache: "no-store",
    });
    if (res.ok) return;
    last = new MetaError("DM", res.status, await res.text());
  }
  throw last;
}

// Mot-cle du commentaire, ou null s'il n'y a rien a faire (pas de mot-cle, ou notre propre compte).
export function keywordFor(igId: string, v: CommentValue): string | null {
  const account = IG_ACCOUNTS[igId];
  if (!account || !v.id || !v.text) return null;
  if (v.from?.id === igId || v.from?.username === account.handle) return null;
  return detectKeyword(v.text);
}

// Envoie le DM puis cree la ligne Notion. Le DM parti, un echec Notion ne bloque pas le tunnel.
export async function replyToComment(igId: string, token: string, v: CommentValue, kw: string) {
  const username = v.from?.username || "inconnu";
  await sendPrivateReply(igId, token, v.id!, dmText(kw, username));
  try {
    await createContact({
      prenom: `@${username}`,
      pseudo: username,
      reseau: "Instagram",
      motCle: KEYWORDS[kw].motCle,
      entite: KEYWORDS[kw].entite,
      langue: "FR",
      statut: "DM envoyé",
      commentaireId: v.id,
    });
  } catch (e) {
    console.error("[ig-dm] Notion", e);
  }
}
