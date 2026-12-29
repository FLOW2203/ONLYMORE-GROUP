import crypto from "node:crypto";

// Verifie que l'appel vient du workflow GitHub de ce depot, sur main.
// Aucun mot de passe partage : GitHub signe un jeton court, on controle sa signature.
const ISSUER = "https://token.actions.githubusercontent.com";
const REPO = "FLOW2203/ONLYMORE-GROUP";
export const AUDIENCE = "https://www.onlymore.group";

export async function isGithubWorkflow(authorization: string | null): Promise<boolean> {
  try {
    const jwt = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const [h, p, s] = jwt.split(".");
    if (!h || !p || !s) return false;
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    if (header.alg !== "RS256" || !header.kid) return false;

    const res = await fetch(`${ISSUER}/.well-known/jwks`, { cache: "no-store" });
    if (!res.ok) return false;
    const { keys } = (await res.json()) as { keys: Array<crypto.JsonWebKey & { kid?: string }> };
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;

    const ok = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${h}.${p}`),
      crypto.createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(s, "base64url")
    );
    if (!ok) return false;

    const c = JSON.parse(Buffer.from(p, "base64url").toString());
    const now = Date.now() / 1000;
    return (
      c.iss === ISSUER &&
      c.aud === AUDIENCE &&
      String(c.repository).toLowerCase() === REPO.toLowerCase() &&
      c.ref === "refs/heads/main" &&
      typeof c.exp === "number" && c.exp > now &&
      (c.nbf === undefined || c.nbf <= now + 60)
    );
  } catch {
    return false;
  }
}
