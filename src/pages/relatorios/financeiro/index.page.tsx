import { zodResolver } from '@hookform/resolvers/zod';
import { format } from '@formkit/tempo';
import { useMutation } from '@tanstack/react-query';
import pdfMake from 'pdfmake/build/pdfmake';
import { FileText } from 'phosphor-react';
import { useCallback, useRef } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Form/Button';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { ReportsTabs } from '@/components/ReportsTabs';
import { useWorkshop } from '@/hooks/workshop';
import { api } from '@/lib/apiClient';
import { docDefinitions } from '@/report/docDefinitions';
import { headerReport } from '@/report/header';
import { stylesTable } from '@/report/stylesTable';
import {
  cleanTableData,
  columnsTitleTable,
  rowsTable,
  tableContent,
} from '@/report/table';
import { usePermissions } from '@/utils/permissions';
import { withSSRAuth } from '@/utils/withSSRAuth';

// Página movida de /configuracoes pra cá em 08/12/2026 (ver CLAUDE.md) —
// saiu da própria Configurações e virou a 1ª aba da nova seção
// Relatórios, junto dos relatórios de OS e de Clientes & Veículos.
// Conteúdo idêntico ao que já existia (só o lugar mudou).

// Mesma fonte usada pelo admin-web-amip pro pdfmake (CDN oficial do
// projeto, versão compatível com pdfmake 0.1.x/0.2.x) — sem isso, o
// pdfmake não sabe de onde carregar Roboto e o PDF sai sem texto nenhum.
const pdfMakeFonts = {
  Roboto: {
    normal:
      'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.1.66/fonts/Roboto/Roboto-Regular.ttf',
    bold: 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.1.66/fonts/Roboto/Roboto-Medium.ttf',
    italics:
      'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.1.66/fonts/Roboto/Roboto-Italic.ttf',
    bolditalics:
      'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.1.66/fonts/Roboto/Roboto-MediumItalic.ttf',
  },
};

// ============ SCHEMA: RELATÓRIO FINANCEIRO ============
const reportFormSchema = zod
  .object({
    from: zod.string().min(1, 'Informe a data inicial'),
    to: zod.string().min(1, 'Informe a data final'),
  })
  .refine((data) => new Date(data.from) <= new Date(data.to), {
    message: 'A data inicial não pode ser depois da final',
    path: ['to'],
  });

type IReportFormData = zod.infer<typeof reportFormSchema>;

// Mesmo formato que ServiceOrderPaymentsReportItem devolve na API
// (ver openapi.yaml, api-argila-auto) — order_code/customer_name
// enriquecidos no backend, não resolvidos aqui no front.
interface IPaymentReportItem {
  id: string;
  order_code: string;
  customer_name: string;
  amount: number;
  payment_method:
    | 'CASH'
    | 'PIX'
    | 'CREDIT_CARD'
    | 'DEBIT_CARD'
    | 'BOLETO'
    | 'BANK_TRANSFER';
  status: 'PENDING' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELED';
  paid_at: string | null;
}

const PAYMENT_METHOD_LABEL: Record<
  IPaymentReportItem['payment_method'],
  string
> = {
  CASH: 'Dinheiro',
  PIX: 'Pix',
  CREDIT_CARD: 'Cartão de crédito',
  DEBIT_CARD: 'Cartão de débito',
  BOLETO: 'Boleto',
  BANK_TRANSFER: 'Transferência',
};

// PENDING nunca aparece nessa lista de verdade (o relatório filtra por
// paid_at, que só existe depois de confirmado — ver
// ShowServiceOrderPaymentsReportUseCase na API), mas o enum completo do
// schema inclui o status mesmo assim; mapeado por completude.
const PAYMENT_STATUS_LABEL: Record<IPaymentReportItem['status'], string> = {
  PENDING: 'Pendente',
  PARTIALLY_PAID: 'Parcial',
  PAID: 'Pago',
  CANCELED: 'Estornado',
};

const PAYMENT_STATUS_STYLE: Record<IPaymentReportItem['status'], string> = {
  PENDING: 'tableStatusPending',
  PARTIALLY_PAID: 'tableStatusPending',
  PAID: 'tableStatusOk',
  CANCELED: 'tableStatusAlert',
};

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export default function RelatorioFinanceiroPage() {
  const { data: workshop } = useWorkshop();
  const { canViewFinancials } = usePermissions();

  // Aba aberta de forma síncrona no clique do botão (mesmo padrão do
  // admin-web-amip) — abrir via window.open() só depois que a mutation
  // resolve é assíncrono demais pro navegador associar ao gesto do
  // usuário, e ele bloqueia como pop-up.
  const printWindowRef = useRef<Window | null>(null);

  const { control: reportControl, handleSubmit: handleReportSubmit } =
    useForm<IReportFormData>({
      resolver: zodResolver(reportFormSchema),
      defaultValues: { from: '', to: '' },
    });

  const buildAndOpenReportPdf = useCallback(
    (payments: IPaymentReportItem[], from: string, to: string) => {
      pdfMake.fonts = pdfMakeFonts;

      cleanTableData();

      const fromLabel = format(
        new Date(`${from}T00:00:00`),
        'DD/MM/YYYY',
        'pt-BR'
      );
      const toLabel = format(new Date(`${to}T00:00:00`), 'DD/MM/YYYY', 'pt-BR');

      const header = headerReport(
        `RELATÓRIO FINANCEIRO — ${fromLabel} a ${toLabel}`,
        workshop?.name ?? 'ArgilaAuto'
      );

      columnsTitleTable(['OS', 'Cliente', 'Método', 'Valor', 'Situação']);

      payments.forEach((payment) => {
        rowsTable([
          payment.order_code,
          payment.customer_name,
          PAYMENT_METHOD_LABEL[payment.payment_method],
          formatCurrencyBRL(payment.amount),
          {
            text: PAYMENT_STATUS_LABEL[payment.status],
            style: PAYMENT_STATUS_STYLE[payment.status],
          },
        ]);
      });

      const details = tableContent({
        registerCount: String(payments.length),
        countLabel: 'pagamentos',
        columnWidths: ['18%', '32%', '18%', '16%', '16%'],
      });

      const doc = docDefinitions({
        header,
        details,
        styles: stylesTable,
        haveFooter: true,
      });

      const printWindow = printWindowRef.current;

      pdfMake.createPdf(doc).getBlob((blob) => {
        const url = URL.createObjectURL(blob);

        if (printWindow) {
          printWindow.location.href = url;
        } else {
          window.open(url, '_blank');
        }
      });
    },
    [workshop?.name]
  );

  const { mutateAsync: generateReportMutate, isPending: isLoadingReport } =
    useMutation({
      mutationFn: async ({ from, to }: IReportFormData) => {
        const response = await api.get('/service-order-payments/report', {
          params: { from, to },
        });

        return response.data.payments as IPaymentReportItem[];
      },
      onSuccess: (payments, { from, to }) => {
        if (payments.length === 0) {
          printWindowRef.current?.close();

          toast.error('Nenhum pagamento encontrado nesse período.', {
            position: 'bottom-center',
            autoClose: 5000,
          });

          return;
        }

        buildAndOpenReportPdf(payments, from, to);
      },
      onError: () => {
        printWindowRef.current?.close();

        toast.error('Não foi possível gerar o relatório. Tente novamente.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });

  const handleGenerateReport: SubmitHandler<IReportFormData> = useCallback(
    async (formData) => {
      // Precisa ser a primeira coisa no handler, ainda de forma síncrona,
      // pro navegador contar como parte do gesto de clique.
      printWindowRef.current = window.open('', '_blank');

      await generateReportMutate(formData);
    },
    [generateReportMutate]
  );

  return (
    <AppShell
      title='Relatórios'
      subtitle='Financeiro, Ordens de Serviço e Clientes & Veículos'
    >
      <ReportsTabs active='financeiro' />

      {!canViewFinancials ? (
        <div className='rounded-[10px] border border-border bg-surface p-10 text-center shadow-[0_1px_2px_rgba(43,36,32,0.06),0_8px_24px_-12px_rgba(43,36,32,0.14)]'>
          <h3 className='font-display text-lg font-bold'>
            Sem acesso a esta página
          </h3>
          <p className='mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-text-muted'>
            Relatórios são restritos a administradores e recepção.
          </p>
        </div>
      ) : (
        <section className='rounded-[10px] border border-border bg-surface p-6'>
          <h2 className='font-display text-lg font-bold'>
            Relatório financeiro
          </h2>
          <p className='mt-1 text-[13px] text-text-muted'>
            Gera um PDF com todos os pagamentos confirmados no período (exclui
            pendentes, lista estornados fora do total).
          </p>

          <form
            onSubmit={handleReportSubmit(handleGenerateReport)}
            noValidate
            className='mt-4 flex flex-col items-stretch gap-4 sm:flex-row sm:flex-wrap sm:items-end'
          >
            <div className='w-full sm:w-52'>
              <InputFormControl
                control={reportControl}
                name='from'
                label='De'
                type='date'
              />
            </div>
            <div className='w-full sm:w-52'>
              <InputFormControl
                control={reportControl}
                name='to'
                label='Até'
                type='date'
              />
            </div>
            <div className='w-full sm:w-52'>
              <Button type='submit' disabled={isLoadingReport}>
                <span className='inline-flex items-center justify-center gap-2'>
                  <FileText size={18} />
                  {isLoadingReport ? 'Gerando...' : 'Gerar PDF'}
                </span>
              </Button>
            </div>
          </form>
        </section>
      )}
    </AppShell>
  );
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    props: {},
  };
});
