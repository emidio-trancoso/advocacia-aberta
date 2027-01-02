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
 *   CUSTOMERIO_TOKEN      envio do código por e-mail, pelo Customer.io; sem ele ou sem o espaço, a tela não oferece o código
 *   CUSTOMERIO_ESPACO     número do espaço de trabalho (workspace) de onde o código sai
 *   EMAIL_REMETENTE       remetente do código (endereço de domínio autenticado no Customer.io)
 *   CONTA_CODIGO_NO_REGISTRO  "1" escreve o código no registro. Só para desenvolvimento.
 */

export interface Config {
  readonly url: string;
  readonly segredo: string;
  readonly recursos: readonly string[];
  readonly banco: string;
  readonly porta: number;
  readonly google: { readonly id: string; readonly segredo: string } | null;
  readonly customerio: { readonly token: string; readonly espaco: string } | null;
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
  const customerioToken = env.CUSTOMERIO_TOKEN?.trim();
  const customerioEspaco = env.CUSTOMERIO_ESPACO?.trim();
  const googleId = env.GOOGLE_CLIENT_ID?.trim();
  const googleSegredo = env.GOOGLE_CLIENT_SECRET?.trim();
  return {
    url,
    segredo,
    recursos,
    banco: env.CONTA_BANCO?.trim() || "./conta.sqlite",
    porta: Number(env.PORT ?? 3010),
    google: googleId && googleSegredo ? { id: googleId, segredo: googleSegredo } : null,
    customerio: customerioToken && customerioEspaco ? { token: customerioToken, espaco: customerioEspaco } : null,
    remetente: env.EMAIL_REMETENTE?.trim() || '"Advocacia Aberta" <conta@ola.apolus.ai>',
    // O registro da máquina fica 90 dias: em produção, código e e-mail nunca vão para lá.
    codigoNoRegistro: env.CONTA_CODIGO_NO_REGISTRO === "1" && env.NODE_ENV !== "production",
  };
}
