/**
 * Configuração do serviço de conta, lida do ambiente.
 *
 *   CONTA_URL             endereço público deste serviço (ex.: https://conta.advocaciaaberta.org)
 *   CONTA_SEGREDO         segredo do Better Auth, 32 caracteres ou mais
 *   CONTA_RECURSOS        endereços dos MCPs que aceitam este login, separados por vírgula
 *   CONTA_BANCO           arquivo SQLite (padrão: ./conta.sqlite)
 *   PORT                  porta (padrão: 3010)
 *   GOOGLE_CLIENT_ID      cliente OAuth do Google; sem os dois, o botão do Google não aparece
 *   GOOGLE_CLIENT_SECRET
 *   RESEND_API_KEY        envio do código por e-mail; sem ela, o código só sai no registro
 *   EMAIL_REMETENTE       remetente do código (ex.: "Advocacia Aberta <conta@advocaciaaberta.org>")
 *   CONTA_CODIGO_NO_REGISTRO  "1" escreve o código no registro. Só para desenvolvimento.
 */

export interface Config {
  readonly url: string;
  readonly segredo: string;
  readonly recursos: readonly string[];
  readonly banco: string;
  readonly porta: number;
  readonly google: { readonly id: string; readonly segredo: string } | null;
  readonly resend: string | null;
  readonly remetente: string;
  readonly codigoNoRegistro: boolean;
}

function obrigatoria(env: Record<string, string | undefined>, nome: string): string {
  const valor = env[nome]?.trim();
  if (!valor) throw new Error(`Falta a variável ${nome}.`);
  return valor;
}

export function lerConfig(env: Record<string, string | undefined> = process.env): Config {
  const url = obrigatoria(env, "CONTA_URL").replace(/\/+$/, "");
  const segredo = obrigatoria(env, "CONTA_SEGREDO");
  if (segredo.length < 32) throw new Error("CONTA_SEGREDO precisa de 32 caracteres ou mais.");
  const recursos = obrigatoria(env, "CONTA_RECURSOS").split(",").map((r) => r.trim()).filter(Boolean);
  for (const endereco of [url, ...recursos]) {
    if (!URL.canParse(endereco)) throw new Error(`Endereço inválido na configuração: ${endereco}`);
  }
  const googleId = env.GOOGLE_CLIENT_ID?.trim();
  const googleSegredo = env.GOOGLE_CLIENT_SECRET?.trim();
  return {
    url,
    segredo,
    recursos,
    banco: env.CONTA_BANCO?.trim() || "./conta.sqlite",
    porta: Number(env.PORT ?? 3010),
    google: googleId && googleSegredo ? { id: googleId, segredo: googleSegredo } : null,
    resend: env.RESEND_API_KEY?.trim() || null,
    remetente: env.EMAIL_REMETENTE?.trim() || "Advocacia Aberta <conta@advocaciaaberta.org>",
    codigoNoRegistro: env.CONTA_CODIGO_NO_REGISTRO === "1",
  };
}
