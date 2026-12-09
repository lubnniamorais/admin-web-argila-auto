import Link from 'next/link';

// Sub-navegação da seção Relatórios — mesmo padrão do admin-web-amip
// (src/components/ReportsTabs), adaptado pros tokens visuais do
// ArgilaAuto: cada aba é uma ROTA própria (não troca de estado
// client-side), navegação por `<Link>` normal. Nova em 08/12/2026 (ver
// CLAUDE.md) — financeiro saiu de Configurações, OS e Clientes & Veículos
// são novos.
type IReportTabValue = 'financeiro' | 'ordens-de-servico' | 'clientes-veiculos';

interface IReportTab {
  value: IReportTabValue;
  label: string;
}

const REPORT_TABS: IReportTab[] = [
  { value: 'financeiro', label: 'Financeiro' },
  { value: 'ordens-de-servico', label: 'Ordens de Serviço' },
  { value: 'clientes-veiculos', label: 'Clientes & Veículos' },
];

interface IReportsTabsProps {
  active: IReportTabValue;
}

export function ReportsTabs({ active }: IReportsTabsProps) {
  return (
    <div className='mb-6 flex flex-row flex-wrap gap-5 border-b border-border'>
      {REPORT_TABS.map((tab) => {
        const isActive = tab.value === active;
        const href = `/relatorios/${tab.value}`;

        return (
          <Link
            key={tab.value}
            href={href}
            aria-current={isActive ? 'page' : undefined}
            onClick={(event) => {
              // Evita um "flash" de navegação ao clicar na própria aba
              // já ativa (Next ainda dispara um ciclo de rota mesmo pro
              // mesmo href) — mesmo racional de proteção simples, sem
              // mexer em nada do router em si.
              if (isActive) {
                event.preventDefault();
              }
            }}
            className={`-mb-px border-b-2 pb-2.5 text-[14px] font-bold transition-colors ${
              isActive
                ? 'border-clay text-clay-deep'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
