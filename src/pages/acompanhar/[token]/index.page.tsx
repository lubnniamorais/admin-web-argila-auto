import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useState } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AuthShell } from '@/components/AuthShell';
import { buttonClassName, Button } from '@/components/Form/Button';
import { Input } from '@/components/Form/Input';
import { Logo } from '@/components/Logo';
import {
  ORDER_STATUS_BADGE_CLASSNAME,
  ORDER_STATUS_LABEL,
} from '@/utils/orderStatus';

// Cliente HTTP próprio desta página, separado do `api` compartilhado
// (`src/lib/apiClient.ts`) de propósito — aquele sempre manda
// `Authorization: Bearer <token da equipe>` e tem um interceptor de
// refresh/signOut pensado pra sessão da equipe (ver `src/lib/api.ts`).
// Esta página é pública, sem login nenhum (GET/POST /track/:token tem
// `security: []` na API) — usada por qualquer pessoa com o link, inclusive
// alguém da equipe com uma sessão própria já aberta no mesmo navegador.
// Reaproveitar o `api` arriscaria mandar o Bearer da equipe sem
// necessidade, ou disparar aquele interceptor (signOut da equipe) por um
// 401/404 que não tem nada a ver com a sessão dela.
const trackingApi = axios.create({ baseURL: process.env.NEXT_PUBLIC_API_URL });

type IPublicTrackingStatus =
  | 'PENDING_QUOTE'
  | 'AWAITING_APPROVAL'
  | 'REJECTED'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'AWAITING_PART'
  | 'READY_FOR_PICKUP'
  | 'COMPLETED'
  | 'CANCELED';

interface IPublicTrackingItem {
  id: string;
  type: 'PART' | 'SERVICE';
  name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  notes: string | null;
}

// Espelha `ServiceOrderForCustomerAccount` do openapi.yaml (api-argila-auto)
// — mesmo schema usado pelo app do cliente final (canal A, autenticado) e
// por este link público (canal B). Só os campos que esta tela usa de
// verdade (sem `payments`/`checklist_photos` — fora de escopo desta
// entrega, ver CLAUDE.md).
interface IPublicTrackingServiceOrder {
  id: string;
  order_code: string;
  status: IPublicTrackingStatus;
  customer_complaint: string;
  diagnosis: string | null;
  total_amount: number;
  estimated_delivery_date: string | null;
  approved_at: string | null;
  approver_name: string | null;
  rejected_at: string | null;
  rejecter_name: string | null;
  rejection_reason: string | null;
  vehicle: {
    plate: string | null;
    brand: string;
    model: string;
    year: number | null;
    color: string | null;
  };
  workshop: {
    name: string;
  };
  // Novo em 06/12/2026 (decisão confirmada com o usuário) — a página
  // pública só mostrava veículo/quilometragem, sem dizer de qual cliente
  // era a OS; quem abre o link pode não ser a mesma pessoa que recebeu.
  customer: {
    name: string;
  };
  items: IPublicTrackingItem[];
}

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

// "assinatura eletrônica simples" — nome E CPF obrigatórios nos dois
// formulários (decisão confirmada com o usuário, 04/12/2026: CPF virou
// obrigatório, não só o nome — reforça a "assinatura" com um
// identificador de verdade), motivo continua opcional (só na rejeição).
// A API já recusa com 400 se algum dos dois vier vazio (ver
// openapi.yaml, POST /track/:token/approve e /reject) — a validação aqui
// só evita a pessoa chegar a tentar enviar sem preencher. Sem máscara/
// validação de dígito verificador aqui de propósito: é texto livre, a
// API não valida formato, só presença.
const approveSchema = zod.object({
  approverName: zod.string().min(1, 'Informe seu nome completo'),
  approverDocument: zod.string().min(1, 'Informe seu CPF'),
});
type IApproveFormData = zod.infer<typeof approveSchema>;

const rejectSchema = zod.object({
  rejecterName: zod.string().min(1, 'Informe seu nome completo'),
  rejecterDocument: zod.string().min(1, 'Informe seu CPF'),
  reason: zod.string().optional(),
});
type IRejectFormData = zod.infer<typeof rejectSchema>;

type IDecisionForm = 'none' | 'approve' | 'reject';

export default function PublicTrackingPage() {
  const router = useRouter();
  const token =
    typeof router.query.token === 'string' ? router.query.token : '';
  const queryClient = useQueryClient();

  const queryKey = ['public-tracking', token];

  const {
    data: order,
    isLoading,
    isError,
  } = useQuery({
    queryKey,
    queryFn: async (): Promise<IPublicTrackingServiceOrder> => {
      const response = await trackingApi.get(`/track/${token}`);
      return response.data.service_order;
    },
    enabled: token.length > 0,
    retry: false,
  });

  const [decisionForm, setDecisionForm] = useState<IDecisionForm>('none');

  const {
    register: registerApprove,
    handleSubmit: handleApproveSubmit,
    formState: { errors: approveErrors, isSubmitting: isApproving },
  } = useForm<IApproveFormData>({ resolver: zodResolver(approveSchema) });

  const {
    register: registerReject,
    handleSubmit: handleRejectSubmit,
    formState: { errors: rejectErrors, isSubmitting: isRejecting },
  } = useForm<IRejectFormData>({ resolver: zodResolver(rejectSchema) });

  const handleApprove: SubmitHandler<IApproveFormData> = async ({
    approverName,
    approverDocument,
  }) => {
    try {
      await trackingApi.post(`/track/${token}/approve`, {
        approverName,
        approverDocument,
      });
      toast.success('Orçamento aprovado!');
      setDecisionForm('none');
      queryClient.invalidateQueries({ queryKey });
    } catch {
      toast.error(
        'Não foi possível aprovar — talvez esse orçamento já tenha sido decidido. Atualize a página.'
      );
    }
  };

  const handleReject: SubmitHandler<IRejectFormData> = async ({
    rejecterName,
    rejecterDocument,
    reason,
  }) => {
    try {
      await trackingApi.post(`/track/${token}/reject`, {
        rejecterName,
        rejecterDocument,
        reason: reason || undefined,
      });
      toast.success('Orçamento recusado.');
      setDecisionForm('none');
      queryClient.invalidateQueries({ queryKey });
    } catch {
      toast.error(
        'Não foi possível recusar — talvez esse orçamento já tenha sido decidido. Atualize a página.'
      );
    }
  };

  if (!router.isReady || isLoading) {
    return (
      <AuthShell wide>
        <p className='text-center text-text-muted'>Carregando...</p>
      </AuthShell>
    );
  }

  if (isError || !order) {
    return (
      <AuthShell wide>
        <Head>
          <title>Link inválido — ArgilaAuto</title>
        </Head>
        <div className='flex flex-col items-center text-center'>
          <Logo size={32} />
          <p className='mt-5 text-text-muted'>
            Esse link não existe, está expirado, ou já não é mais válido. Entre
            em contato com a oficina pra conseguir um novo link.
          </p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell wide>
      <Head>
        <title>{order.order_code} — ArgilaAuto</title>
      </Head>

      <div className='flex flex-col items-center text-center'>
        <Logo size={32} />
        <p className='mt-2 text-[12.5px] text-text-muted'>
          {order.workshop.name}
        </p>
      </div>

      <div className='mt-5 flex items-center justify-between'>
        <span className='font-mono text-sm text-text-muted'>
          {order.order_code}
        </span>
        <span
          className={`inline-flex rounded-full px-2.5 py-1 text-[12px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
        >
          {ORDER_STATUS_LABEL[order.status]}
        </span>
      </div>

      <div className='mt-4 rounded-[9px] border border-border bg-surface-2 p-3 text-[13px]'>
        <div className='font-semibold'>
          {order.vehicle.brand} {order.vehicle.model}
          {order.vehicle.plate && (
            <span className='ml-1 font-mono font-normal text-text-muted'>
              · {order.vehicle.plate}
            </span>
          )}
        </div>
        <p className='mt-1 text-text-muted'>{order.customer.name}</p>
        <p className='mt-2 text-text-muted'>{order.customer_complaint}</p>
        {order.diagnosis && (
          <p className='mt-2'>
            <span className='font-bold'>Diagnóstico: </span>
            {order.diagnosis}
          </p>
        )}
      </div>

      {order.items.length > 0 && (
        <div className='mt-4'>
          <p className='mb-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
            Peças e serviços
          </p>
          <ul className='flex flex-col gap-1.5 text-[13px]'>
            {order.items.map((item) => (
              <li key={item.id} className='flex items-center justify-between'>
                <span>
                  {item.quantity}x {item.name}
                </span>
                <span className='font-mono'>
                  {formatCurrencyBRL(item.subtotal)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className='mt-4 flex items-center justify-between border-t border-border pt-3'>
        <span className='font-bold'>Total</span>
        <span className='font-mono font-bold'>
          {formatCurrencyBRL(order.total_amount)}
        </span>
      </div>

      {/* Decisão do cliente — só faz sentido oferecer enquanto a OS está
          em AWAITING_APPROVAL (a API já rejeita com 400 fora disso, mas
          nem mostrar os botões evita a pessoa tentar e levar um erro). */}
      {order.status === 'AWAITING_APPROVAL' && decisionForm === 'none' && (
        <div className='mt-5 flex gap-2'>
          <button
            type='button'
            onClick={() => setDecisionForm('approve')}
            className={buttonClassName('primary')}
          >
            Aprovar orçamento
          </button>
          <button
            type='button'
            onClick={() => setDecisionForm('reject')}
            className={buttonClassName('ghost')}
          >
            Recusar
          </button>
        </div>
      )}

      {order.status === 'AWAITING_APPROVAL' && decisionForm === 'approve' && (
        <form
          onSubmit={handleApproveSubmit(handleApprove)}
          noValidate
          className='mt-5'
        >
          <p className='text-[12.5px] text-text-muted'>
            Confirme seu nome completo — é a sua "assinatura" de aprovação.
          </p>
          <Input
            label='Nome completo'
            {...registerApprove('approverName')}
            error={approveErrors.approverName?.message}
          />
          <Input
            label='CPF'
            {...registerApprove('approverDocument')}
            error={approveErrors.approverDocument?.message}
          />
          <div className='mt-4 flex gap-2'>
            <Button type='submit' disabled={isApproving}>
              {isApproving ? 'Aprovando...' : 'Confirmar aprovação'}
            </Button>
            <button
              type='button'
              onClick={() => setDecisionForm('none')}
              className={buttonClassName('ghost', 'w-auto px-4')}
            >
              Voltar
            </button>
          </div>
        </form>
      )}

      {order.status === 'AWAITING_APPROVAL' && decisionForm === 'reject' && (
        <form
          onSubmit={handleRejectSubmit(handleReject)}
          noValidate
          className='mt-5'
        >
          <p className='text-[12.5px] text-text-muted'>
            Confirme seu nome completo — é a sua "assinatura" de recusa. Você
            pode entrar em contato com a oficina pra reabrir o orçamento depois.
          </p>
          <Input
            label='Nome completo'
            {...registerReject('rejecterName')}
            error={rejectErrors.rejecterName?.message}
          />
          <Input
            label='CPF'
            {...registerReject('rejecterDocument')}
            error={rejectErrors.rejecterDocument?.message}
          />
          <Input label='Motivo (opcional)' {...registerReject('reason')} />
          <div className='mt-4 flex gap-2'>
            <Button type='submit' disabled={isRejecting}>
              {isRejecting ? 'Enviando...' : 'Confirmar recusa'}
            </Button>
            <button
              type='button'
              onClick={() => setDecisionForm('none')}
              className={buttonClassName('ghost', 'w-auto px-4')}
            >
              Voltar
            </button>
          </div>
        </form>
      )}

      {order.approved_at && order.approver_name && (
        <p className='mt-4 text-[12.5px] text-good'>
          Aprovado por {order.approver_name}.
        </p>
      )}
      {order.status === 'REJECTED' && order.rejecter_name && (
        <p className='mt-4 text-[12.5px] text-crit'>
          Recusado por {order.rejecter_name}
          {order.rejection_reason ? ` — "${order.rejection_reason}"` : ''}.
        </p>
      )}
    </AuthShell>
  );
}
