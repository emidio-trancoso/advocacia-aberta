/**
 * O servidor de login: quem a pessoa é, e os tokens que o conector confere.
 *
 * Duas entradas: a conta Google, que é o caminho de um clique, e um código de seis
 * dígitos enviado por e-mail, para quem não usa Google. Não há senha. Nos dois casos o
 * e-mail chega confirmado: o Google atesta, o código prova.
 *
 * Os tokens de acesso são JWT assinados, emitidos para o endereço do MCP (o `aud`). O
 * conector confere a assinatura pelas chaves públicas em /api/auth/jwks, sem consultar
 * este serviço a cada chamada.
 */

import { Database } from "bun:sqlite";
import { betterAuth } from "better-auth";
import { emailOTP, jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import type { Config } from "./config";
import { enviarCodigo } from "./email";
import { formaDaEntrada, registrarEntrada } from "./entrada";

const SEM_TOKENS_DO_PROVEDOR = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
} as const;

/**
 * O que vai da pessoa dentro do token de acesso, além do identificador. O conector lê o
 * e-mail do próprio token, sem outra chamada; mas só vai o que o programa pediu e a
 * pessoa autorizou: e-mail com o escopo `email`, nome com o escopo `profile`. Programa que
 * pediu só `openid` recebe um token sem nome nem e-mail.
 */
export function dadosDaPessoaNoToken(info: {
  user?: { email?: unknown; emailVerified?: unknown; name?: unknown } | null;
  scopes?: readonly string[] | null;
}): Record<string, unknown> {
  const { user } = info;
  if (!user) return {};
  const escopos = new Set(info.scopes ?? []);
  return {
    ...(escopos.has("email") ? { email: user.email, email_verified: user.emailVerified } : {}),
    ...(escopos.has("profile") ? { name: user.name } : {}),
  };
}

export function criarAuth(config: Config, banco: Database) {
  return betterAuth({
    appName: "Advocacia Aberta",
    baseURL: config.url,
    secret: config.segredo,
    database: banco,
    emailAndPassword: { enabled: false },
    // O limite de pedidos da biblioteca só liga sozinho com NODE_ENV=production. Aqui fica
    // ligado sempre: o endereço é público. Conta por endereço de rede e por caminho.
    rateLimit: { enabled: true, window: 60, max: 120 },
    socialProviders: config.google
      ? { google: { clientId: config.google.id, clientSecret: config.google.segredo, prompt: "select_account" } }
      : undefined,
    // O Google devolve tokens dele junto com a identidade. Este serviço só precisa saber
    // quem a pessoa é, e nunca chama o Google em nome dela: os tokens não são guardados.
    databaseHooks: {
      // A foto do perfil do Google não serve para nada aqui: não é guardada.
      user: {
        create: {
          before: async (pessoa) => ({ data: { ...pessoa, image: null } }),
          // Por onde a conta entrou, gravado uma vez (entrada.ts). Se o pedido não diz com
          // segurança, ou se a gravação falha, a conta fica sem esse registro: o login segue.
          after: async (pessoa, pedido) => {
            const forma = formaDaEntrada(pedido);
            if (!forma) return;
            try {
              registrarEntrada(banco, pessoa.id, forma);
            } catch {
              console.error(JSON.stringify({ evento: "entrada_nao_registrada", ts: new Date().toISOString() }));
            }
          },
        },
        update: { before: async (pessoa) => ({ data: "image" in pessoa ? { ...pessoa, image: null } : pessoa }) },
      },
      // A sessão de login não guarda o endereço de rede nem o navegador de quem entrou.
      session: {
        create: { before: async (sessao) => ({ data: { ...sessao, ipAddress: null, userAgent: null } }) },
      },
      account: {
        create: { before: async (conta) => ({ data: { ...conta, ...SEM_TOKENS_DO_PROVEDOR } }) },
        update: { before: async (conta) => ({ data: { ...conta, ...SEM_TOKENS_DO_PROVEDOR } }) },
      },
    },
    // O /token do Better Auth é o do plugin de JWT; o do OAuth é /oauth2/token.
    disabledPaths: ["/token"],
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") return;
          await enviarCodigo(config, email, otp);
        },
      }),
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: "/entrar",
        consentPage: "/autorizar",
        scopes: ["openid", "profile", "email", "offline_access"],
        // Os MCPs para os quais este serviço emite token. Token pedido para outro
        // endereço é recusado aqui, e o conector recusa token emitido para outro.
        resources: [...config.recursos],
        // Claude, ChatGPT e os outros programas se registram sozinhos ao conectar
        // (RFC 7591); não há como cadastrar cada instalação à mão.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultResources: [...config.recursos],
        // Programa de terminal (Claude Code, Codex) volta para http://localhost:porta; o
        // padrão "web" só aceita https. "infer" decide pelo endereço de volta de cada um.
        clientRegistrationDefaultApplicationType: "infer",
        customAccessTokenClaims: dadosDaPessoaNoToken,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof criarAuth>;
