// Link público de acompanhamento da OS (GET/POST /track/:token, API) —
// decisão confirmada com o usuário em 04/12/2026: por enquanto não existe
// nenhum app pronto pra abrir esse link (o app do cliente final vai ser
// nativo, em React Native, ainda não construído) — pra não travar esse
// ponto, a própria página pública roda aqui mesmo neste admin
// (`/acompanhar/[token]`, sem autenticação, ver aquele arquivo). Usa
// `window.location.origin` (nunca uma env var nova) porque o destino é
// este mesmo deploy — se um dia o app React Native assumir esse papel,
// só essa função muda.
export function buildPublicTrackingUrl(token: string): string {
  return `${window.location.origin}/acompanhar/${token}`;
}
