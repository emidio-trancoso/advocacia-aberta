// Marca da Advocacia Aberta para o handshake do MCP.
//
// O ícone vai embutido como data URI (a spec aceita "URL or data URI" em Icon.src)
// em vez de apontar para uma URL. Assim ele não depende de o site estar no ar nem de
// haver um servidor de arquivos ao lado: o mesmo binário serve o ícone na VM, atrás do
// Caddy, e no cluster, onde o serviço é ClusterIP privado e não existe /var/www.
//
// O SVG fica como texto legível e a codificação é feita aqui — um blob base64 no
// fonte esconderia a marca de quem for editá-la.

const MARCA_CLARA = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Advocacia Aberta"><rect width="64" height="64" rx="14" fill="#FAFAF8"/><g transform="translate(5.28 2.96) scale(0.8)"><path d="M24.7 12h20.3v7h-20.3z" fill="#EA2D29"/><path d="M5 12h20v7h-20z" fill="#F28423"/><path d="M5 19h7v13.3h-7z" fill="#F7E614"/><path d="M5 32h7v13h-7z" fill="#46AE4B"/><path d="M5 45h20.3v7h-20.3z" fill="#2B76B9"/><path d="M25 45h20v7h-20z" fill="#6C388B"/><path d="M45 12L61.79 13.80V60.66L45 52z" fill="#111111"/></g></svg>`;

// Variante para fundo escuro: mesmo desenho e mesmas seis cores, com o fundo escuro e a
// porta clara.
const MARCA_ESCURA = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Advocacia Aberta"><rect width="64" height="64" rx="14" fill="#111111"/><g transform="translate(5.28 2.96) scale(0.8)"><path d="M24.7 12h20.3v7h-20.3z" fill="#EA2D29"/><path d="M5 12h20v7h-20z" fill="#F28423"/><path d="M5 19h7v13.3h-7z" fill="#F7E614"/><path d="M5 32h7v13h-7z" fill="#46AE4B"/><path d="M5 45h20.3v7h-20.3z" fill="#2B76B9"/><path d="M25 45h20v7h-20z" fill="#6C388B"/><path d="M45 12L61.79 13.80V60.66L45 52z" fill="#F1F0EA"/></g></svg>`;

function dataUri(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const ICONES_DA_MARCA = [
  {
    src: dataUri(MARCA_CLARA),
    mimeType: "image/svg+xml",
    sizes: ["any"],
    theme: "light" as const,
  },
  {
    src: dataUri(MARCA_ESCURA),
    mimeType: "image/svg+xml",
    sizes: ["any"],
    theme: "dark" as const,
  },
];
