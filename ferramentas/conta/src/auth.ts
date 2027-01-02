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

const SEM_TOKENS_DO_PROVEDOR = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
} as const;

export function criarAuth(config: Config, banco: Database) {
  return betterAuth({
    appName: "Advocacia Aberta",
    baseURL: config.url,
    secret: config.segredo,
    database: banco,
    emailAndPassword: { enabled: false },
    socialProviders: config.google
      ? { google: { clientId: config.google.id, clientSecret: config.google.segredo, prompt: "select_account" } }
      : undefined,
    // O Google devolve tokens dele junto com a identidade. Este serviço só precisa saber
    // quem a pessoa é, e nunca chama o Google em nome dela: os tokens não são guardados.
    databaseHooks: {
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
        // O conector lê o e-mail do próprio token, sem outra chamada.
        customAccessTokenClaims: ({ user }) =>
          user ? { email: user.email, email_verified: user.emailVerified, name: user.name } : {},
      }),
    ],
  });
}

export type Auth = ReturnType<typeof criarAuth>;
