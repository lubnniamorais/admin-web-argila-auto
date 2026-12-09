import { withSSRAuth } from '@/utils/withSSRAuth';

// /relatorios sozinho não renderiza nada — sempre redireciona pra
// primeira aba (Financeiro). Redirect no servidor (não um useEffect no
// client) pra nunca piscar uma página vazia antes de navegar.
export default function RelatoriosIndexPage() {
  return null;
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    redirect: {
      destination: '/relatorios/financeiro',
      permanent: false,
    },
  };
});
