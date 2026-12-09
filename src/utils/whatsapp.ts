// Monta um link "wa.me" a partir de um telefone brasileiro salvo em
// qualquer formato (ex. "(11) 99999-9999") — novo em 2026-12-09, primeiro
// uso de WhatsApp no projeto (Insights por IA do Dashboard, decisão
// confirmada com o usuário: contato direto com o cliente a partir do
// alerta de manutenção preventiva).
export function buildWhatsAppLink(phone: string): string {
  const digits = phone.replace(/\D/g, '');

  // Já vem com o código do país (ex. "55119999..."/13 dígitos) — usa como
  // está. Sem o "55", assume Brasil e prefixa (DDD+número, 10 ou 11
  // dígitos é o caso normal de telefone cadastrado aqui).
  const digitsWithCountryCode = digits.startsWith('55')
    ? digits
    : `55${digits}`;

  return `https://wa.me/${digitsWithCountryCode}`;
}
