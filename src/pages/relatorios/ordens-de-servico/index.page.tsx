import { zodResolver } from '@hookform/resolvers/zod';
import { format } from '@formkit/tempo';
import { useMutation } from '@tanstack/react-query';
import pdfMake from 'pdfmake/build/pdfmake';
import { FileText } from 'phosphor-react';
import { useCallback, useRef, useState } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Form/Button';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { ReportsTabs } from '@/components/ReportsTabs';
import { SegmentedControl } from '@/components/SegmentedControl';
import { IServiceOrder } from '@/hooks/serviceOrders';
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
import { IOrderStatus, ORDER_STATUS_LABEL } from '@/utils/orderStatus';
import { usePermissions } from '@/utils/permissions';
import { withSSRAuth } from '@/utils/withSSRAuth';

// Mesma fonte usada pelo admin-web-amip pro pdfmake — ver
// /relatorios/financeiro pro mesmo comentário completo.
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

// Mesmo filtro rápido de status já usado em /ordens-de-servico (decisão
// de reaproveitar o agrupamento, não os 9 status crus um a um) —
// duplicado aqui de propósito (3 linhas, mesmo padrão de não-abstração
// já usado no projeto pra esse tipo de constante pequena). `ALL` (sem
// filtro) inclui CANCELED, que não entra em nenhum dos outros 3 grupos.
const STATUS_FILTER_OPTIONS = [
  { value: 'ALL', label: 'Todos' },
  { value: 'QUOTE', label: 'Orçamentos' },
  { value: 'IN_PROGRESS', label: 'Em andamento' },
  { value: 'COMPLETED', label: 'Concluídos' },
] as const;

type IStatusFilter = (typeof STATUS_FILTER_OPTIONS)[number]['value'];

const STATUS_FILTER_GROUPS: Record<IStatusFilter, IOrderStatus[] | undefined> =
  {
    ALL: undefined,
    QUOTE: ['PENDING_QUOTE', 'AWAITING_APPROVAL', 'REJECTED', 'APPROVED'],
    IN_PROGRESS: ['IN_PROGRESS', 'AWAITING_PART', 'READY_FOR_PICKUP'],
    COMPLETED: ['COMPLETED'],
  };

// Estilo de cada status no PDF (ver src/report/stylesTable.ts — só 3
// variantes existem: Ok/Alert/Pending) — COMPLETED é o único desfecho
// "bom" de verdade; CANCELED/REJECTED são os dois jeitos de uma OS não
// virar serviço; todo o resto é "em andamento" (nem bom nem ruim ainda).
function statusReportStyle(status: IOrderStatus): string {
  if (status === 'COMPLETED') {
    return 'tableStatusOk';
  }

  if (status === 'CANCELED' || status === 'REJECTED') {
    return 'tableStatusAlert';
  }

  return 'tableStatusPending';
}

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

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export default function RelatorioOrdensDeServicoPage() {
  const { data: workshop } = useWorkshop();
  const { canViewFinancials } = usePermissions();

  const [statusFilter, setStatusFilter] = useState<IStatusFilter>('ALL');

  const printWindowRef = useRef<Window | null>(null);

  const { control: reportControl, handleSubmit: handleReportSubmit } =
    useForm<IReportFormData>({
      resolver: zodResolver(reportFormSchema),
      defaultValues: { from: '', to: '' },
    });

  const buildAndOpenReportPdf = useCallback(
    (serviceOrders: IServiceOrder[], from: string, to: string) => {
      pdfMake.fonts = pdfMakeFonts;

      cleanTableData();

      const fromLabel = format(
        new Date(`${from}T00:00:00`),
        'DD/MM/YYYY',
        'pt-BR'
      );
      const toLabel = format(new Date(`${to}T00:00:00`), 'DD/MM/YYYY', 'pt-BR');

      const header = headerReport(
        `RELATÓRIO DE ORDENS DE SERVIÇO — ${fromLabel} a ${toLabel}`,
        workshop?.name ?? 'ArgilaAuto'
      );

      columnsTitleTable(['OS', 'Cliente', 'Veículo', 'Status', 'Valor']);

      serviceOrders.forEach((order) => {
        rowsTable([
          order.order_code,
          order.customer.name,
          `${order.vehicle.brand} ${order.vehicle.model}${
            order.vehicle.plate ? ` · ${order.vehicle.plate}` : ''
          }`,
          {
            text: ORDER_STATUS_LABEL[order.status],
            style: statusReportStyle(order.status),
          },
          formatCurrencyBRL(order.total_amount),
        ]);
      });

      const details = tableContent({
        registerCount: String(serviceOrders.length),
        countLabel: 'ordens de serviço',
        columnWidths: ['16%', '28%', '26%', '16%', '14%'],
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
        const response = await api.get('/service-orders/report', {
          params: {
            from,
            to,
            status: STATUS_FILTER_GROUPS[statusFilter],
          },
          // Mesmo motivo de useServiceOrders: sem isso, o Axios serializa
          // um array de status como "status[]=A&status[]=B" (colchetes),
          // que o parser de query da API não reconhece como array.
          paramsSerializer: { indexes: null },
        });

        return response.data.service_orders as IServiceOrder[];
      },
      onSuccess: (serviceOrders, { from, to }) => {
        if (serviceOrders.length === 0) {
          printWindowRef.current?.close();

          toast.error('Nenhuma OS encontrada nesse período.', {
            position: 'bottom-center',
            autoClose: 5000,
          });

          return;
        }

        buildAndOpenReportPdf(serviceOrders, from, to);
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
      <ReportsTabs active='ordens-de-servico' />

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
            Relatório de Ordens de Serviço
          </h2>
          <p className='mt-1 text-[13px] text-text-muted'>
            Gera um PDF com as OS recebidas no período, filtráveis por status.
          </p>

          <form
            onSubmit={handleReportSubmit(handleGenerateReport)}
            noValidate
            className='mt-4 flex flex-col gap-4'
          >
            <div className='flex flex-col items-stretch gap-4 sm:flex-row sm:flex-wrap sm:items-end'>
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
            </div>

            <div className='w-full sm:max-w-xl'>
              <span className='mb-1.5 block text-[12.5px] font-semibold text-text-muted'>
                Status
              </span>
              <SegmentedControl
                options={[...STATUS_FILTER_OPTIONS]}
                value={statusFilter}
                onChange={setStatusFilter}
              />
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
