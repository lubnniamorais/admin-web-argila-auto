import { useQueries, useQuery } from '@tanstack/react-query';

import { api } from '@/lib/apiClient';
import { IOrderStatus } from '@/utils/orderStatus';

// Espelha ServiceOrderItem do openapi.yaml (api-argila-auto) — NÃO traz
// nome de peça/serviço resolvido (só `part_id`/`service_id`), diferente
// de `customer`/`vehicle` na própria OS — o presenter do lado da equipe
// não enriquece isso (só o presenter do cliente final e o de
// report-data fazem). Resolver o nome pra exibir é responsabilidade de
// quem usa este tipo (ver `ordens-de-servico/index.page.tsx`).
export interface IServiceOrderItem {
  id: string;
  service_order_id: string;
  type: 'PART' | 'SERVICE';
  part_id: string | null;
  service_id: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
  notes: string | null;
  stock_deducted: boolean;
}

export interface IServiceOrderCustomerSummary {
  id: string;
  name: string;
}

export interface IServiceOrderVehicleSummary {
  id: string;
  plate: string | null;
  brand: string;
  model: string;
  year: number | null;
}

export type IUrgencyLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

// Espelha o schema ServiceOrder do openapi.yaml — snake_case, sem
// conversão. Alguns campos (aprovação/rejeição pelo cliente, nota
// fiscal) existem no schema real mas ainda não são usados por nenhuma
// tela deste admin. `public_tracking_token`/`public_link_expires_at`
// passaram a ser usados em 04/12/2026 (link público de acompanhamento,
// ver `/acompanhar/[token]` e `src/utils/publicTrackingLink.ts`) — o
// token já existe desde a criação da OS (gerado no servidor, ver
// `prisma-service-orders-repository.ts` da API), então nenhuma mudança
// de API foi necessária, só expor o campo aqui.
export interface IServiceOrder {
  id: string;
  workshop_id: string;
  order_number: number;
  order_code: string;
  customer_id: string;
  vehicle_id: string;
  customer: IServiceOrderCustomerSummary;
  vehicle: IServiceOrderVehicleSummary;
  status: IOrderStatus;
  current_mileage: number;
  customer_complaint: string;
  diagnosis: string | null;
  total_amount: number;
  received_at: string;
  estimated_delivery_date: string | null;
  delivered_at: string | null;
  // Novo em 05/12/2026 — só não-null enquanto status === 'AWAITING_PART';
  // guarda o destino de verdade (IN_PROGRESS ou READY_FOR_PICKUP) que o
  // "tentar de novo" (getValidNextStatuses) tem que pedir — nunca
  // adivinhado/hardcoded no front. Ver api-argila-auto/CLAUDE.md.
  awaiting_part_target_status: IOrderStatus | null;
  ai_urgency_suggestion: IUrgencyLevel | null;
  ai_urgency_reason: string | null;
  ai_urgency_generated_at: string | null;
  mechanic_urgency_feedback: IUrgencyLevel | null;
  mechanic_urgency_feedback_at: string | null;
  created_at: string;
  updated_at: string;
  items: IServiceOrderItem[];
  public_tracking_token: string;
  public_link_expires_at: string | null;
}

export interface IUseServiceOrdersParams {
  // Aceita um status só (Ordens de Serviço não filtra por padrão, só
  // busca) ou uma lista (Orçamentos, que precisa achar OS em 4 status ao
  // mesmo tempo: PENDING_QUOTE/AWAITING_APPROVAL/REJECTED/APPROVED — ver
  // CLAUDE.md, "Próxima coisa a fazer"). A API aceita isso desde
  // 04/11/2026 (ver api-argila-auto/CLAUDE.md) — repetindo a chave
  // "status=" na URL, não com colchetes.
  status?: IOrderStatus | IOrderStatus[];
  searchParam?: string;
  page?: number;
  perPage?: number;
}

export interface IUseServiceOrdersResult {
  serviceOrders: IServiceOrder[];
  totalCount: number;
}

// Lista de OS — usada pela Lista de Ordens de Serviço (única view desde
// 03/11/2026, Kanban removido) e por Orçamentos (mesmo endpoint, filtro
// de status diferente).
export function useServiceOrders({
  status,
  searchParam,
  page = 1,
  perPage = 20,
}: IUseServiceOrdersParams) {
  return useQuery({
    queryKey: ['service-orders', { status, searchParam, page, perPage }],
    // Polling de 15s, sempre ativo (decisão confirmada com o usuário em
    // 04/12/2026) — a aprovação/rejeição do orçamento pelo cliente
    // (`AWAITING_APPROVAL` -> `APPROVED`/`REJECTED`) agora só acontece
    // pelo link público de acompanhamento, fora do controle da equipe;
    // sem polling, a lista só mostraria essa mudança depois de um F5
    // manual. `refetchIntervalInBackground` fica no padrão do TanStack
    // Query (desligado) — não busca com a aba em segundo plano.
    refetchInterval: 15000,
    queryFn: async (): Promise<IUseServiceOrdersResult> => {
      const response = await api.get('/service-orders', {
        params: {
          status,
          searchParam: searchParam || undefined,
          page,
          perPage,
        },
        // Só importa quando `status` é um array (Orçamentos): por padrão o
        // Axios serializaria `status: ['A','B']` como `status[]=A&status[]=B`
        // (colchetes), que o parser de query do Express desta API NÃO
        // reconhece como array (vira uma chave literal "status[]", vazia
        // pro filtro) — `indexes: null` faz o Axios repetir a chave sem
        // colchetes (`status=A&status=B`), do jeito que o Express entende
        // automaticamente. Confirmado testando os dois lados antes de
        // implementar (ver api-argila-auto/CLAUDE.md). Sem efeito quando
        // `status` é uma string só (uso de sempre, Ordens de Serviço).
        paramsSerializer: { indexes: null },
      });

      return {
        serviceOrders: response.data.service_orders,
        totalCount: Number(response.headers['x-total-count-registers'] ?? 0),
      };
    },
  });
}

// `ServiceOrderItem` só traz `part_id`/`service_id` (ver comentário no
// tipo acima) — resolve o nome pra exibir no modal de detalhes com uma
// chamada por item (GET /parts/{id} ou /services/{id}), deduplicada por
// id e cacheada pelo TanStack Query (reabrir o mesmo modal, ou ver a
// mesma peça em itens diferentes, não refaz a chamada). Poucos itens por
// OS na prática (1 a poucas unidades), por isso N chamadas pequenas em
// vez de buscar o catálogo inteiro só pra resolver alguns nomes.
export function useServiceOrderItemNames(items: IServiceOrderItem[]) {
  const partIds = [
    ...new Set(
      items
        .filter((item) => item.type === 'PART' && item.part_id)
        .map((item) => item.part_id as string)
    ),
  ];
  const serviceIds = [
    ...new Set(
      items
        .filter((item) => item.type === 'SERVICE' && item.service_id)
        .map((item) => item.service_id as string)
    ),
  ];

  const partQueries = useQueries({
    queries: partIds.map((id) => ({
      queryKey: ['parts', id],
      queryFn: async (): Promise<{ id: string; name: string }> => {
        const response = await api.get(`/parts/${id}`);

        return { id, name: response.data.part.name };
      },
    })),
  });

  const serviceQueries = useQueries({
    queries: serviceIds.map((id) => ({
      queryKey: ['services', id],
      queryFn: async (): Promise<{ id: string; name: string }> => {
        const response = await api.get(`/services/${id}`);

        return { id, name: response.data.service.name };
      },
    })),
  });

  const names: Record<string, string> = {};

  for (const query of [...partQueries, ...serviceQueries]) {
    if (query.data) {
      names[query.data.id] = query.data.name;
    }
  }

  return names;
}
