import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import Head from 'next/head';
import { MagnifyingGlass } from 'phosphor-react';
import { useEffect, useState } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { Dialog } from '@/components/Dialog';
import { AlertDialog } from '@/components/Form/AlertDialog';
import { Button } from '@/components/Form/Button';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { SelectPickerFormControl } from '@/components/Form/SelectPickerFormControl';
import { Textarea } from '@/components/Form/Textarea';
import { Pagination } from '@/components/Pagination';
import {
  IServiceOrderPayment,
  useServiceOrderPayments,
} from '@/hooks/serviceOrderPayments';
import { IServiceOrder, useServiceOrders } from '@/hooks/serviceOrders';
import { api } from '@/lib/apiClient';
import {
  IOrderStatus,
  ORDER_STATUS_BADGE_CLASSNAME,
  ORDER_STATUS_LABEL,
} from '@/utils/orderStatus';
import {
  PAYMENT_METHOD_LABEL,
  PAYMENT_METHOD_OPTIONS,
  PAYMENT_METHOD_VALUES,
} from '@/utils/paymentMethod';
import {
  PAYMENT_STATUS_BADGE_CLASSNAME,
  PAYMENT_STATUS_LABEL,
} from '@/utils/paymentStatus';
import { usePermissions } from '@/utils/permissions';
import { withSSRAuth } from '@/utils/withSSRAuth';

const SEARCH_DEBOUNCE_MS = 400;
const LIST_PER_PAGE = 10;

// Status a partir dos quais dá pra registrar pagamento — decisão
// confirmada com o usuário (03/12/2026): não faz sentido cobrar o
// cliente antes do serviço realmente começar (PENDING_QUOTE/
// AWAITING_APPROVAL/REJECTED ainda são negociação, nem o cliente
// aceitou o orçamento; CANCELED é desfecho encerrado). Só libera de
// IN_PROGRESS em diante — inclui todos os status depois dele na
// sequência (AWAITING_PART/READY_FOR_PICKUP/COMPLETED), nunca
// APPROVED sozinho (aprovar o orçamento não é a mesma coisa de já
// estar em execução).
const PAYABLE_ORDER_STATUSES: IOrderStatus[] = [
  'IN_PROGRESS',
  'AWAITING_PART',
  'READY_FOR_PICKUP',
  'COMPLETED',
];

function canRegisterPaymentForStatus(status: IOrderStatus): boolean {
  return PAYABLE_ORDER_STATUSES.includes(status);
}

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

// Mesmo racional de requiredCoercedNumber já usado em
// ordens-de-servico/pecas-e-servicos — '' tem que virar "obrigatório",
// não "zero" (zod.coerce.number('') dá 0).
function requiredCoercedNumber(message: string) {
  return zod.preprocess(
    (value) => (value === '' ? undefined : value),
    zod.coerce
      .number({ invalid_type_error: message, required_error: message })
      .min(0, 'Não pode ser negativo')
  );
}

// ============ SCHEMA: REGISTRAR PAGAMENTO (POST .../payments) ============
const registerPaymentSchema = zod.object({
  amount: requiredCoercedNumber('Valor é obrigatório').refine(
    (value) => value > 0,
    'Valor precisa ser maior que zero'
  ),
  paymentMethod: zod.enum(PAYMENT_METHOD_VALUES, {
    message: 'Selecione a forma de pagamento',
  }),
});
type IRegisterPaymentFormData = zod.infer<typeof registerPaymentSchema>;
// ============ FIM SCHEMA: REGISTRAR PAGAMENTO ============

// ============ CÉLULA: SALDO DEVEDOR DA LINHA ============
// Um componente local (não um arquivo à parte — mesmo padrão já usado
// pra helpers pequenos desta tela, ex. `RemovedBadge` em
// clientes-veiculos) só pra isolar a chamada de `useServiceOrderPayments`
// POR LINHA da lista — a API não devolve saldo devedor pronto no
// `GET /service-orders` (só em cada `GET .../payments` individual, ver
// hooks/serviceOrderPayments.ts), então cada linha busca os próprios
// pagamentos pra calcular. N chamadas (uma por OS visível na página),
// aceitável pro volume de uma página só (10 OS) — mesmo critério já
// documentado pra `useServiceOrderItemNames`.
function OrderBalanceCell({ order }: { order: IServiceOrder }) {
  const { data: payments, isLoading } = useServiceOrderPayments(order.id);

  if (isLoading || !payments) {
    return <span className='text-text-muted'>...</span>;
  }

  // Só pagamento CONFIRMADO (status PAID) conta como "já pago" — desde
  // 08/12/2026 (ver CLAUDE.md, bloqueio de COMPLETED com saldo devedor).
  // Antes contava qualquer pagamento != CANCELED, incluindo PENDING (ex.:
  // Pix ainda não confirmado), o que fazia o saldo cair pra zero na tela
  // mesmo sem nenhum dinheiro recebido de verdade.
  //
  // Number(payment.amount) — bug real encontrado testando esta mudança:
  // a API devolve `amount` como STRING (Decimal do Prisma serializado,
  // ex. "598"), mas o tipo `IServiceOrderPayment.amount: number` promete
  // um number (mentira de tipo, nunca convertido no hook). Com 2+
  // pagamentos, `sum + payment.amount` fazia CONCATENAÇÃO de string (o
  // operador `+` concatena quando qualquer operando é string) em vez de
  // soma — ex. 0 + "598" + "2" = "05982", não 600. `order.total_amount -
  // paidAmount` então subtraía um número gigante errado (saldo exibido:
  // "-R$ 5.382,00" num caso real de 2 pagamentos de R$598+R$2 numa OS de
  // R$600). `Number(...)` força a conversão numérica de verdade.
  const paidAmount = payments
    .filter((payment) => payment.status === 'PAID')
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
  const remainingBalance = order.total_amount - paidAmount;

  return (
    <span
      className={`font-mono font-bold ${
        remainingBalance > 0 ? 'text-warn' : 'text-good'
      }`}
    >
      {formatCurrencyBRL(remainingBalance)}
    </span>
  );
}
// ============ FIM CÉLULA: SALDO DEVEDOR DA LINHA ============

// Nova em 03/12/2026 (pedido do usuário) — pagamentos deixaram de ser
// uma aba dentro do modal de detalhes da OS ("ficava muito amontoado",
// atrapalhava a leitura) e viraram esta tela própria, no menu lateral.
// Lista TODAS as OS (não só as com saldo pendente — decisão confirmada
// com o usuário: serve também de histórico financeiro geral, não só
// painel de cobrança) com o saldo devedor de cada uma; clicar numa linha
// abre o mesmo bloco de sempre (saldo + histórico + registrar/confirmar/
// cancelar pagamento), só que num modal próprio desta página, não mais
// dentro do modal de detalhes da OS.
export default function PagamentosPage() {
  const queryClient = useQueryClient();
  const { canManagePayments } = usePermissions();

  // FUNCTIONS (lista de OS)
  const [listSearchInput, setListSearchInput] = useState('');
  const [listSearchParam, setListSearchParam] = useState('');
  const [listPage, setListPage] = useState(1);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setListSearchParam(listSearchInput);
      setListPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [listSearchInput]);

  const { data: listData, isLoading: isLoadingList } = useServiceOrders({
    searchParam: listSearchParam,
    page: listPage,
    perPage: LIST_PER_PAGE,
  });
  // END FUNCTIONS (lista de OS)

  // FUNCTIONS (modal de pagamentos da OS selecionada)
  // Lida sempre de dentro de `listData` (nunca um snapshot do clique) —
  // mesmo racional já documentado em ordens-de-servico/index.page.tsx.
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  const selectedOrder = selectedOrderId
    ? (listData?.serviceOrders.find((order) => order.id === selectedOrderId) ??
      null)
    : null;

  function closePaymentsModal() {
    setSelectedOrderId(null);
  }

  // Sem checagem de role pra LISTAR (GET .../payments) — os 3 papéis
  // veem o histórico, igual à API. canManagePayments só controla as
  // ações (registrar/confirmar/cancelar), ver utils/permissions.ts.
  const { data: payments } = useServiceOrderPayments(selectedOrder?.id);

  // Saldo devedor calculado no front a partir do total da OS (itens) e
  // da soma dos pagamentos CONFIRMADOS (PAID) — a API não devolve esse
  // cálculo pronto (ver GET .../payments no openapi.yaml, "sem cálculo
  // de saldo devedor na resposta"). Usado tanto pro resumo quanto pra
  // montar a mensagem de erro de "valor maior que o saldo devedor" sem
  // mostrar a mensagem crua da API (ver CLAUDE.md). PAID-only desde
  // 08/12/2026 (ver CLAUDE.md, OrderBalanceCell acima) — antes contava
  // qualquer pagamento != CANCELED, incluindo PENDING. `Number(...)`
  // pelo mesmo motivo do OrderBalanceCell acima (bug real de
  // concatenação de string com 2+ pagamentos, `amount` vem como string
  // da API).
  const paidAmount = (payments ?? [])
    .filter((payment) => payment.status === 'PAID')
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
  const remainingBalance = selectedOrder
    ? selectedOrder.total_amount - paidAmount
    : 0;

  const {
    control: paymentControl,
    handleSubmit: handleRegisterPaymentSubmit,
    reset: resetPaymentForm,
    setValue: setPaymentValue,
  } = useForm<IRegisterPaymentFormData>({
    resolver: zodResolver(registerPaymentSchema),
    defaultValues: {
      amount: '' as unknown as number,
      // '' força escolha ativa — mesmo truque de cast já usado pro campo
      // de papel em /equipe (nenhuma forma de pagamento é "mais
      // provável" o suficiente pra vir pré-selecionada).
      paymentMethod: '' as unknown as IRegisterPaymentFormData['paymentMethod'],
    },
  });

  // O valor tem que bater o saldo devedor EXATO desde 08/12/2026 (ver
  // CLAUDE.md) — em vez de deixar a pessoa digitar e arriscar errar, o
  // campo já nasce preenchido com o saldo certo e fica `disabled` (ver
  // JSX, prop `disabled` no InputFormControl). Reage a qualquer mudança
  // no saldo (ex.: confirmar outro pagamento) pra nunca ficar com um
  // valor desatualizado.
  useEffect(() => {
    if (selectedOrder && payments) {
      setPaymentValue(
        'amount',
        remainingBalance > 0 ? remainingBalance : ('' as unknown as number)
      );
    }
  }, [selectedOrder?.id, remainingBalance, payments, setPaymentValue]);

  const {
    mutateAsync: registerPaymentMutate,
    isPending: isRegisteringPayment,
  } = useMutation({
    mutationFn: async ({ amount, paymentMethod }: IRegisterPaymentFormData) => {
      if (!selectedOrder) {
        throw new Error('Nenhuma OS selecionada.');
      }

      await api.post(`/service-orders/${selectedOrder.id}/payments`, {
        amount,
        paymentMethod,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['service-order-payments', selectedOrder?.id],
      });
      // Saldo devedor de QUALQUER linha pode ter mudado — invalida a
      // lista inteira (cada linha recalcula o próprio saldo).
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });
      toast.success('Pagamento registrado.');
    },
    onError: (error) => {
      // O 400 alcançável por aqui seria o de valor não bater o saldo —
      // na prática não deveria mais acontecer (o campo é `disabled`,
      // sempre preenchido com `remainingBalance` de verdade, ver
      // useEffect acima) ou "OS já paga"/"OS cancelada" (o formulário já
      // some nesses casos, ver JSX abaixo) — mas mantém uma mensagem
      // própria em PT-BR por segurança, nunca a mensagem crua da API.
      if (axios.isAxiosError(error) && error.response?.status === 400) {
        toast.error(
          `Não foi possível registrar o pagamento — confira o saldo devedor (${formatCurrencyBRL(remainingBalance)}) e tente de novo.`
        );
        return;
      }

      toast.error('Não foi possível registrar o pagamento.');
    },
  });

  const handleRegisterPayment: SubmitHandler<IRegisterPaymentFormData> = async (
    formData
  ) => {
    try {
      await registerPaymentMutate(formData);
      resetPaymentForm({
        amount: '' as unknown as number,
        paymentMethod:
          '' as unknown as IRegisterPaymentFormData['paymentMethod'],
      });
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };

  // Confirmar (PENDING → PAID) é ação direta, sem AlertDialog — decisão
  // confirmada com o usuário: não é destrutiva, só avança o pagamento.
  // `variables` guarda o pagamento em voo, pra desabilitar só o botão
  // daquela linha (não a lista inteira) enquanto a chamada está em voo.
  const {
    mutate: confirmPaymentMutate,
    isPending: isConfirmingPayment,
    variables: confirmingPayment,
  } = useMutation({
    mutationFn: async (payment: IServiceOrderPayment) => {
      if (!selectedOrder) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.post(
        `/service-orders/${selectedOrder.id}/payments/${payment.id}/confirm`
      );

      // Só presente (true) quando este pagamento zerou o saldo devedor
      // com a OS já em "Pronto para retirada" — a própria API já moveu
      // ela pra "Concluído" sozinha (ver CLAUDE.md, 08/12/2026).
      return { autoCompleted: response.data.auto_completed as boolean };
    },
    onSuccess: ({ autoCompleted }) => {
      queryClient.invalidateQueries({
        queryKey: ['service-order-payments', selectedOrder?.id],
      });
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });

      if (autoCompleted) {
        toast.success(
          `Pagamento confirmado — OS movida pra "${ORDER_STATUS_LABEL.COMPLETED}" automaticamente.`
        );
        return;
      }

      toast.success('Pagamento confirmado.');
    },
    onError: () => {
      toast.error('Não foi possível confirmar o pagamento.');
    },
  });

  // Cancelar/estornar (→ CANCELED) PEDE confirmação — decisão confirmada
  // com o usuário, mesmo padrão de ação destrutiva (remover item,
  // excluir cliente) já usado no projeto. `cancellationReason` é um
  // campo extra opcional dentro do próprio AlertDialog.
  const [paymentToCancel, setPaymentToCancel] =
    useState<IServiceOrderPayment | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');

  const { mutate: cancelPaymentMutate, isPending: isCancelingPayment } =
    useMutation({
      mutationFn: async () => {
        if (!selectedOrder || !paymentToCancel) {
          throw new Error('Nenhum pagamento selecionado.');
        }

        await api.post(
          `/service-orders/${selectedOrder.id}/payments/${paymentToCancel.id}/cancel`,
          { cancellationReason: cancellationReason.trim() || undefined }
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-payments', selectedOrder?.id],
        });
        queryClient.invalidateQueries({ queryKey: ['service-orders'] });
        toast.success(
          paymentToCancel?.status === 'PAID'
            ? 'Pagamento estornado.'
            : 'Pagamento cancelado.'
        );
        setPaymentToCancel(null);
        setCancellationReason('');
      },
      onError: () => {
        toast.error('Não foi possível cancelar o pagamento.');
      },
    });
  // END FUNCTIONS (modal de pagamentos da OS selecionada)

  return (
    <AppShell
      title='Pagamentos'
      subtitle='Saldo devedor e histórico de pagamentos de cada OS'
    >
      <Head>
        <title>Pagamentos | ArgilaAuto</title>
      </Head>

      <div className='mt-5 rounded-[10px] border border-border bg-surface p-5'>
        <div className='relative w-full sm:max-w-xs'>
          <MagnifyingGlass
            size={16}
            className='pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted'
          />
          <input
            type='text'
            value={listSearchInput}
            onChange={(event) => setListSearchInput(event.target.value)}
            placeholder='Buscar por OS, placa, cliente, queixa...'
            className='w-full rounded-[9px] border border-border-strong bg-background py-2.5 pr-3.5 pl-9 text-sm text-foreground outline-none focus:outline-2 focus:outline-clay focus:outline-offset-1'
          />
        </div>

        {!listData || listData.serviceOrders.length === 0 ? (
          <p className='mt-5 py-6 text-center text-text-muted'>
            {isLoadingList
              ? 'Carregando...'
              : listSearchParam
                ? 'Nenhuma OS encontrada pra essa busca.'
                : 'Nenhuma OS ainda.'}
          </p>
        ) : (
          <>
            {/* ===== TABELA (telas largas) — mesmo breakpoint (880px) da
                sidebar, ver CLAUDE.md pegadinha #1 sobre classe
                condicional literal. ===== */}
            <div className='mt-5 max-[880px]:hidden overflow-x-auto'>
              <table className='w-full border-collapse text-[13.5px]'>
                <thead>
                  <tr className='border-b border-border text-left text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                    <th className='pb-2 pr-3'>OS</th>
                    <th className='pb-2 pr-3'>Veículo</th>
                    <th className='pb-2 pr-3'>Cliente</th>
                    <th className='pb-2 pr-3'>Status</th>
                    <th className='pb-2'>Saldo devedor</th>
                  </tr>
                </thead>
                <tbody>
                  {listData.serviceOrders.map((order) => (
                    <tr
                      key={order.id}
                      onClick={() => setSelectedOrderId(order.id)}
                      className='cursor-pointer border-b border-border align-top last:border-0 hover:bg-surface-2'
                    >
                      <td className='py-2.5 pr-3 font-mono text-text-muted'>
                        {order.order_code}
                      </td>
                      <td className='py-2.5 pr-3'>
                        <span className='font-semibold'>
                          {order.vehicle.brand} {order.vehicle.model}
                        </span>
                        {order.vehicle.plate && (
                          <span className='ml-1 font-mono text-text-muted'>
                            · {order.vehicle.plate}
                          </span>
                        )}
                      </td>
                      <td className='py-2.5 pr-3'>{order.customer.name}</td>
                      <td className='py-2.5 pr-3'>
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
                        >
                          {ORDER_STATUS_LABEL[order.status]}
                        </span>
                      </td>
                      <td className='py-2.5'>
                        <OrderBalanceCell order={order} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* ===== CARDS (telas estreitas) — evita o scroll horizontal
                da tabela abaixo de 880px, mesmo padrão já usado em
                Clientes/Peças e Serviços/Ordens de Serviço. ===== */}
            <div className='mt-5 hidden max-[880px]:flex flex-col gap-3'>
              {listData.serviceOrders.map((order) => (
                <button
                  key={order.id}
                  type='button'
                  onClick={() => setSelectedOrderId(order.id)}
                  className='block w-full rounded-[10px] border border-border p-4 text-left outline-none focus-visible:outline-2 focus-visible:outline-clay'
                >
                  <div className='flex items-start justify-between gap-2'>
                    <span className='font-mono text-[11px] text-text-muted'>
                      {order.order_code}
                    </span>
                    <span
                      className={`shrink-0 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
                    >
                      {ORDER_STATUS_LABEL[order.status]}
                    </span>
                  </div>

                  <p className='mt-1 font-semibold'>
                    {order.vehicle.brand} {order.vehicle.model}
                    {order.vehicle.plate && (
                      <span className='font-mono font-normal text-text-muted'>
                        {' '}
                        · {order.vehicle.plate}
                      </span>
                    )}
                  </p>
                  <p className='text-text-muted'>{order.customer.name}</p>

                  <div className='mt-2 flex items-center justify-between border-t border-border pt-2'>
                    <span className='text-[11.5px] text-text-muted'>
                      Saldo devedor
                    </span>
                    <OrderBalanceCell order={order} />
                  </div>
                </button>
              ))}
            </div>

            <div className='mt-4'>
              <Pagination
                pageCurrent={listPage}
                totalCount={listData.totalCount}
                perPage={LIST_PER_PAGE}
                onPageChange={setListPage}
              />
            </div>
          </>
        )}
      </div>

      {/* ============ MODAL: PAGAMENTOS DA OS SELECIONADA ============ */}
      <Dialog
        open={selectedOrder !== null}
        onOpenChange={(open) => !open && closePaymentsModal()}
        title={selectedOrder ? `Pagamentos · ${selectedOrder.order_code}` : ''}
        description={
          selectedOrder
            ? `${selectedOrder.vehicle.brand} ${selectedOrder.vehicle.model} · ${selectedOrder.customer.name}`
            : ''
        }
      >
        {selectedOrder && (
          <div>
            <div className='flex items-center justify-between rounded-[9px] border border-border bg-surface-2 px-3 py-2 text-[13px]'>
              <span className='text-text-muted'>Saldo devedor</span>
              <span
                className={`font-mono font-bold ${
                  remainingBalance > 0 ? 'text-warn' : 'text-good'
                }`}
              >
                {formatCurrencyBRL(remainingBalance)}
              </span>
            </div>

            {!payments || payments.length === 0 ? (
              <p className='mt-2 text-[12.5px] text-text-muted'>
                Nenhum pagamento registrado ainda.
              </p>
            ) : (
              <div className='mt-2 flex flex-col gap-1.5'>
                {payments.map((payment) => (
                  <div
                    key={payment.id}
                    className='flex items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-2 text-[12.5px]'
                  >
                    <div className='min-w-0'>
                      <p className='font-semibold'>
                        {formatCurrencyBRL(payment.amount)}{' '}
                        <span className='font-normal text-text-muted'>
                          · {PAYMENT_METHOD_LABEL[payment.payment_method]}
                        </span>
                      </p>
                      <span
                        className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${PAYMENT_STATUS_BADGE_CLASSNAME[payment.status]}`}
                      >
                        {PAYMENT_STATUS_LABEL[payment.status]}
                      </span>
                    </div>

                    {canManagePayments && payment.status !== 'CANCELED' && (
                      <div className='flex shrink-0 items-center gap-3'>
                        {payment.status === 'PENDING' && (
                          <button
                            type='button'
                            onClick={() => confirmPaymentMutate(payment)}
                            disabled={
                              isConfirmingPayment &&
                              confirmingPayment?.id === payment.id
                            }
                            className='text-[11.5px] font-bold text-good transition-colors hover:underline disabled:cursor-not-allowed disabled:opacity-60'
                          >
                            Confirmar
                          </button>
                        )}
                        <button
                          type='button'
                          onClick={() => setPaymentToCancel(payment)}
                          className='text-[11.5px] font-bold text-crit transition-colors hover:underline'
                        >
                          {payment.status === 'PAID' ? 'Estornar' : 'Cancelar'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canManagePayments &&
              (!canRegisterPaymentForStatus(selectedOrder.status) ? (
                <p className='mt-3 text-[12px] text-text-muted'>
                  {selectedOrder.status === 'CANCELED'
                    ? 'OS cancelada — não é possível registrar novos pagamentos.'
                    : `Só é possível registrar pagamento a partir de "${ORDER_STATUS_LABEL.IN_PROGRESS}" — essa OS está em "${ORDER_STATUS_LABEL[selectedOrder.status]}".`}
                </p>
              ) : remainingBalance <= 0 ? (
                // Saldo zerado — a API bloquearia com "OS já paga em
                // full" (ver CLAUDE.md, 08/12/2026). Nem mostra o
                // formulário nesse caso, mesmo padrão de "OS cancelada"
                // acima.
                <p className='mt-3 text-[12px] text-good'>
                  OS paga em full — nenhum saldo devedor.
                </p>
              ) : (
                <form
                  onSubmit={handleRegisterPaymentSubmit(handleRegisterPayment)}
                  noValidate
                  className='mt-3 rounded-[9px] border border-border bg-surface-2 p-3'
                >
                  {/* `disabled` desde 08/12/2026 — o valor tem que bater
                      o saldo devedor EXATO (sem parcelamento manual, ver
                      CLAUDE.md), então o campo só mostra o valor certo
                      (preenchido pelo useEffect acima), nunca editável. */}
                  <InputFormControl
                    control={paymentControl}
                    name='amount'
                    label='Valor'
                    type='number'
                    min={0}
                    placeholder='0,00'
                    disabled
                  />

                  <SelectPickerFormControl
                    control={paymentControl}
                    name='paymentMethod'
                    label='Forma de pagamento'
                    placeholder='Selecione'
                    data={PAYMENT_METHOD_OPTIONS}
                  />

                  <div className='mt-4'>
                    <Button type='submit' disabled={isRegisteringPayment}>
                      {isRegisteringPayment
                        ? 'Registrando...'
                        : `Registrar pagamento de ${formatCurrencyBRL(remainingBalance)}`}
                    </Button>
                  </div>
                </form>
              ))}
          </div>
        )}
      </Dialog>
      {/* ============ FIM MODAL: PAGAMENTOS DA OS SELECIONADA ============ */}

      <AlertDialog
        open={paymentToCancel !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPaymentToCancel(null);
            setCancellationReason('');
          }
        }}
        title={
          paymentToCancel?.status === 'PAID'
            ? 'Estornar pagamento?'
            : 'Cancelar pagamento?'
        }
        description={
          paymentToCancel
            ? `${formatCurrencyBRL(paymentToCancel.amount)} via ${
                PAYMENT_METHOD_LABEL[paymentToCancel.payment_method]
              }${
                paymentToCancel.status === 'PAID'
                  ? ' — já estava confirmado como pago.'
                  : '.'
              }`
            : ''
        }
        tone='destructive'
        confirmLabel={
          paymentToCancel?.status === 'PAID' ? 'Estornar' : 'Cancelar'
        }
        confirmLoadingLabel={
          paymentToCancel?.status === 'PAID' ? 'Estornando...' : 'Cancelando...'
        }
        isLoading={isCancelingPayment}
        onConfirm={() => cancelPaymentMutate()}
      >
        <Textarea
          label='Motivo (opcional)'
          value={cancellationReason}
          onChange={(event) => setCancellationReason(event.target.value)}
          rows={2}
          placeholder='Só pra auditoria financeira'
        />
      </AlertDialog>
    </AppShell>
  );
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    props: {},
  };
});
