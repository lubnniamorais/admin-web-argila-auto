import { format } from '@formkit/tempo';
import { useMutation } from '@tanstack/react-query';
import pdfMake from 'pdfmake/build/pdfmake';
import { FileText } from 'phosphor-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';

import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Form/Button';
import { Combobox, IComboboxOption } from '@/components/Form/Combobox';
import { SelectPicker } from '@/components/Form/SelectPicker';
import { ReportsTabs } from '@/components/ReportsTabs';
import { ICustomer, useCustomers } from '@/hooks/customers';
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
import { ORDER_STATUS_LABEL } from '@/utils/orderStatus';
import { usePermissions } from '@/utils/permissions';
import { withSSRAuth } from '@/utils/withSSRAuth';

const SEARCH_DEBOUNCE_MS = 400;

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

function statusReportStyle(status: IServiceOrder['status']): string {
  if (status === 'COMPLETED') {
    return 'tableStatusOk';
  }

  if (status === 'CANCELED' || status === 'REJECTED') {
    return 'tableStatusAlert';
  }

  return 'tableStatusPending';
}

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export default function RelatorioClientesVeiculosPage() {
  const { data: workshop } = useWorkshop();
  const { canViewFinancials } = usePermissions();

  // Mesmo padrão de 2 níveis (busca cliente → escolhe um dos veículos
  // dele) já usado em "Nova Ordem de Serviço" (ordens-de-servico) —
  // reaproveitado aqui pra escolher QUAL veículo gerar o histórico.
  const [customerSearchInput, setCustomerSearchInput] = useState('');
  const [customerSearchParam, setCustomerSearchParam] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<ICustomer | null>(
    null
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState('');

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setCustomerSearchParam(customerSearchInput);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [customerSearchInput]);

  const { data: customersData, isLoading: isLoadingCustomers } = useCustomers({
    page: 1,
    perPage: 8,
    searchParam: customerSearchParam,
  });

  const customerOptions: IComboboxOption[] = (
    customersData?.customers ?? []
  ).map((customer: ICustomer) => ({
    value: customer.id,
    label: customer.name,
    description: customer.document ?? undefined,
  }));

  const vehicleOptions = (selectedCustomer?.vehicles ?? []).map((vehicle) => ({
    label: `${vehicle.plate ?? 'sem placa'} — ${vehicle.brand} ${vehicle.model}${
      vehicle.year ? ` ${vehicle.year}` : ''
    }`,
    value: vehicle.id,
  }));

  const selectedVehicle = selectedCustomer?.vehicles.find(
    (vehicle) => vehicle.id === selectedVehicleId
  );

  const printWindowRef = useRef<Window | null>(null);

  const buildAndOpenReportPdf = useCallback(
    (serviceOrders: IServiceOrder[]) => {
      pdfMake.fonts = pdfMakeFonts;

      cleanTableData();

      const vehicleLabel = selectedVehicle
        ? `${selectedVehicle.plate ?? 'sem placa'} — ${selectedVehicle.brand} ${selectedVehicle.model}`
        : '';

      const header = headerReport(
        `HISTÓRICO DE SERVIÇOS — ${vehicleLabel}`,
        workshop?.name ?? 'ArgilaAuto'
      );

      columnsTitleTable(['Data', 'OS', 'Status', 'Valor']);

      serviceOrders.forEach((order) => {
        rowsTable([
          format(new Date(order.received_at), 'DD/MM/YYYY', 'pt-BR'),
          order.order_code,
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
        columnWidths: ['20%', '26%', '28%', '26%'],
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
    [workshop?.name, selectedVehicle]
  );

  const { mutateAsync: generateReportMutate, isPending: isLoadingReport } =
    useMutation({
      mutationFn: async (vehicleId: string) => {
        const response = await api.get('/service-orders/report', {
          params: { vehicleId },
        });

        return response.data.service_orders as IServiceOrder[];
      },
      onSuccess: (serviceOrders) => {
        if (serviceOrders.length === 0) {
          printWindowRef.current?.close();

          toast.error('Esse veículo ainda não tem nenhuma OS.', {
            position: 'bottom-center',
            autoClose: 5000,
          });

          return;
        }

        buildAndOpenReportPdf(serviceOrders);
      },
      onError: () => {
        printWindowRef.current?.close();

        toast.error('Não foi possível gerar o relatório. Tente novamente.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });

  const handleGenerateReport = useCallback(async () => {
    if (!selectedVehicleId) {
      return;
    }

    printWindowRef.current = window.open('', '_blank');

    await generateReportMutate(selectedVehicleId);
  }, [generateReportMutate, selectedVehicleId]);

  return (
    <AppShell
      title='Relatórios'
      subtitle='Financeiro, Ordens de Serviço e Clientes & Veículos'
    >
      <ReportsTabs active='clientes-veiculos' />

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
            Histórico de serviços por veículo
          </h2>
          <p className='mt-1 text-[13px] text-text-muted'>
            Busca o cliente, escolhe um dos veículos dele e gera um PDF com todo
            o histórico de OS daquele veículo — a "ficha do carro".
          </p>

          <div className='mt-4 flex flex-col items-stretch gap-4 sm:flex-row sm:flex-wrap sm:items-end'>
            <div className='w-full sm:w-72'>
              <Combobox
                id='report-customer'
                label='Cliente'
                placeholder='Buscar cliente...'
                searchPlaceholder='Nome ou documento...'
                emptyLabel='Nenhum cliente encontrado.'
                options={customerOptions}
                searchValue={customerSearchInput}
                onSearchChange={setCustomerSearchInput}
                isLoading={isLoadingCustomers}
                value={selectedCustomer?.id ?? ''}
                selectedLabel={selectedCustomer?.name}
                onSelect={(option) => {
                  const customer = customersData?.customers.find(
                    (item) => item.id === option.value
                  );
                  setSelectedCustomer(customer ?? null);
                  setSelectedVehicleId('');
                }}
              />
            </div>

            <div className='w-full sm:w-72'>
              <SelectPicker
                id='report-vehicle'
                label='Veículo'
                placeholder={
                  selectedCustomer
                    ? 'Selecione o veículo'
                    : 'Escolha um cliente primeiro'
                }
                data={vehicleOptions}
                value={selectedVehicleId}
                onValueChange={setSelectedVehicleId}
                disabled={!selectedCustomer}
              />
            </div>

            <div className='w-full sm:w-52'>
              <Button
                type='button'
                onClick={handleGenerateReport}
                disabled={!selectedVehicleId || isLoadingReport}
              >
                <span className='inline-flex items-center justify-center gap-2'>
                  <FileText size={18} />
                  {isLoadingReport ? 'Gerando...' : 'Gerar PDF'}
                </span>
              </Button>
            </div>
          </div>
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
