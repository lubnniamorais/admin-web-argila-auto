import { zodResolver } from '@hookform/resolvers/zod';
import * as RadixTabs from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import Head from 'next/head';
import pdfMake from 'pdfmake/build/pdfmake';
import { Content, TableCell } from 'pdfmake/interfaces';
import {
  ArrowsClockwise,
  Copy,
  FileText,
  MagnifyingGlass,
  Plus,
  Sparkle,
  Trash,
} from 'phosphor-react';
import { ChangeEvent, useEffect, useState } from 'react';
import { Controller, SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { tv } from 'tailwind-variants';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { Dialog } from '@/components/Dialog';
import { AlertDialog } from '@/components/Form/AlertDialog';
import { buttonClassName, Button } from '@/components/Form/Button';
import { IComboboxOption } from '@/components/Form/Combobox';
import { ComboboxFormControl } from '@/components/Form/ComboboxFormControl';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { SelectPickerFormControl } from '@/components/Form/SelectPickerFormControl';
import { TextareaFormControl } from '@/components/Form/TextareaFormControl';
import { Pagination } from '@/components/Pagination';
import { SegmentedControl } from '@/components/SegmentedControl';
import { ICustomer, useCustomers } from '@/hooks/customers';
import { IPart, useParts } from '@/hooks/parts';
import {
  IServiceOrderChecklistPhoto,
  useServiceOrderChecklistPhotos,
} from '@/hooks/serviceOrderChecklistPhotos';
import {
  IServiceOrder,
  IServiceOrderItem,
  IUrgencyLevel,
  useServiceOrderItemNames,
  useServiceOrders,
} from '@/hooks/serviceOrders';
import { IService, useServices } from '@/hooks/services';
import { useWorkshop } from '@/hooks/workshop';
import { api } from '@/lib/apiClient';
import { docDefinitions } from '@/report/docDefinitions';
import { headerReport } from '@/report/header';
import { stylesTable } from '@/report/stylesTable';
import {
  CHECKLIST_PHASE_LABEL,
  CHECKLIST_PHOTO_CATEGORY_LABEL,
  CHECKLIST_PHOTO_CATEGORY_OPTIONS,
  CHECKLIST_PHOTO_CATEGORY_VALUES,
  IChecklistPhase,
  IChecklistPhotoCategory,
} from '@/utils/checklistPhoto';
import {
  formatDeliveryDate,
  getValidNextStatuses,
  IMissingPart,
  IOrderStatus,
  isOrderOverdue,
  ORDER_STATUS_BADGE_CLASSNAME,
  ORDER_STATUS_LABEL,
} from '@/utils/orderStatus';
import { IPaymentMethod, PAYMENT_METHOD_LABEL } from '@/utils/paymentMethod';
import { usePermissions } from '@/utils/permissions';
import { buildPublicTrackingUrl } from '@/utils/publicTrackingLink';
import {
  URGENCY_LEVEL_BADGE_CLASSNAME,
  URGENCY_LEVEL_LABEL,
} from '@/utils/urgencyLevel';
import { withSSRAuth } from '@/utils/withSSRAuth';

const SEARCH_DEBOUNCE_MS = 400;
const LIST_PER_PAGE = 10;

// Filtro rápido de status — substitui a página `/orcamentos` (removida em
// 28/11/2026, decisão confirmada com o usuário: eram a mesma entidade
// `ServiceOrder`, só com `status` fixo diferente, e a existência das duas
// telas separadas causava confusão de "por que isso tá duplicado"). Cada
// grupo reúne os status que fazem sentido olhar juntos no dia a dia —
// `ALL` (sem filtro) continua incluindo `CANCELED`, que não entra em
// nenhum dos outros 3 grupos de propósito (não é "orçamento" nem "em
// andamento" nem "concluído", é um desfecho à parte). `QUOTE` é
// exatamente o `QUOTE_STATUSES` que a antiga `/orcamentos` usava.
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

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

// Link público de acompanhamento (ver src/utils/publicTrackingLink.ts e
// src/pages/acompanhar/[token]/index.page.tsx) — decisão confirmada com o
// usuário em 04/12/2026: ícone de copiar na Lista (tabela + cards) +
// bloco completo (copiar + regenerar) na aba "Dados" do modal. Copiar em
// si não tem restrição de papel — qualquer um dos 3 pode copiar o link
// pra mandar pro cliente; só regenerar é restrito (canRegeneratePublicLink).
async function handleCopyTrackingLink(order: IServiceOrder) {
  await navigator.clipboard.writeText(
    buildPublicTrackingUrl(order.public_tracking_token)
  );
  toast.success('Link de acompanhamento copiado.');
}

// ============ COMPROVANTE DE SERVIÇO (GET /service-orders/{id}/report-data) ============
// Novo em 08/12/2026 (ver CLAUDE.md) — decisão confirmada com o usuário:
// NÃO é nota fiscal (a oficina ainda não emite NFS-e de verdade, ver
// "Nota fiscal" no CLAUDE.md da API) — é um documento interno,
// "Comprovante de Serviço", com a descrição do que foi feito/trocado no
// veículo, pra entregar ao cliente até a nota fiscal de verdade existir.
// Layout inspirado numa NFS-e real que o usuário mandou como referência
// (blocos com título e borda — Oficina/Cliente/Veículo/itens — igual
// Prestador/Tomador/Discriminação dos Serviços de uma NFS-e), mas SEM
// nenhum elemento de documento fiscal oficial em si (sem ISS/PIS/COFINS,
// sem número de RPS, sem brasão de prefeitura, sem código de
// verificação, sem o nome "Nota Fiscal"/"NFS-e" em lugar nenhum) — só o
// MODELO visual (caixas com título e borda) é o mesmo, o conteúdo
// continua claramente não-fiscal. Reaproveita
// `GET /service-orders/{id}/report-data`, endpoint que já existia na API
// sem nenhuma tela consumindo (itens com nome resolvido, cliente/
// veículo/oficina por extenso, pagamentos — tudo numa chamada só).
interface IServiceOrderReportDataItem {
  id: string;
  type: 'PART' | 'SERVICE';
  name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

interface IServiceOrderReportDataPayment {
  id: string;
  amount: number;
  payment_method: IPaymentMethod;
  status: 'PENDING' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELED';
}

interface IReceiptAddress {
  street: string | null;
  number: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
}

interface IServiceOrderReportData {
  order_code: string;
  current_mileage: number;
  total_amount: number;
  items: IServiceOrderReportDataItem[];
  customer: {
    name: string;
    document: string | null;
    email: string | null;
    phone: string | null;
    address: IReceiptAddress;
  };
  vehicle: {
    plate: string | null;
    brand: string;
    model: string;
    year: number | null;
  };
  workshop: {
    name: string;
    cnpj: string | null;
    phone: string | null;
    logo_url: string | null;
    address: IReceiptAddress;
  };
  payments: IServiceOrderReportDataPayment[];
}

// Junta rua/número/bairro/cidade/UF/CEP numa linha só (ex.: "Av. Agamenon
// Magalhães, Nº 1395 — Caruaru/PE — CEP 55014-000"), pulando o que
// estiver vazio — tanto Workshop quanto Customer têm esse mesmo formato
// de endereço estruturado, todo opcional. `null` quando NADA está
// preenchido, pra quem usa decidir se mostra a linha "Endereço" ou não
// (mesmo padrão de "só mostra CNPJ/telefone se existir").
function formatReceiptAddress(address: IReceiptAddress): string | null {
  const streetLine = [
    address.street,
    address.number ? `Nº ${address.number}` : null,
    address.neighborhood,
  ]
    .filter(Boolean)
    .join(', ');
  const cityLine = [address.city, address.state].filter(Boolean).join('/');
  const zipLine = address.zip_code ? `CEP ${address.zip_code}` : null;

  const line = [streetLine, cityLine, zipLine].filter(Boolean).join(' — ');

  return line || null;
}

// Logo da PRÓPRIA oficina (Workshop.logo_url, quando cadastrada em
// Configurações) — diferente da logo ArgilaAuto no cabeçalho do
// documento (essa vem de NEXT_PUBLIC_REPORT_IMAGE_BASE64, ver
// headerReport). pdfmake só aceita imagem como data URL/base64, nunca
// uma URL remota direta — por isso baixa e converte aqui antes de montar
// o PDF. `null` em qualquer falha (URL quebrada, CORS, sem logo
// cadastrada) — o comprovante é gerado normalmente sem a logo nesse caso,
// nunca bloqueia a geração por causa disso.
async function fetchImageAsDataUrl(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);

    if (!response.ok) {
      return null;
    }

    const blob = await response.blob();

    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

// Mesma fonte usada pelo admin-web-amip pro pdfmake — ver
// /relatorios/financeiro pro mesmo comentário completo.
const RECEIPT_PDF_FONTS = {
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

// Mesma borda fina (--border-strong) em toda caixa do comprovante —
// diferente do `table.ts` genérico dos outros relatórios (bordas
// brancas/invisíveis, só linhas de separação sutis), aqui a borda
// aparece de propósito, pro documento ficar organizado em caixas
// distintas, igual a referência de NFS-e.
const RECEIPT_BOX_LAYOUT = {
  hLineWidth: () => 0.75,
  vLineWidth: () => 0.75,
  hLineColor: () => '#D2C1B0',
  vLineColor: () => '#D2C1B0',
};

// Linha label/valor — conteúdo DENTRO de uma receiptBoxedSection (sem
// borda própria, só texto em colunas).
function receiptInfoRow(label: string, value: string): Content {
  return {
    columns: [
      {
        text: label,
        bold: true,
        fontSize: 9.5,
        color: '#6B5C50',
        width: 110,
      },
      { text: value || '—', fontSize: 9.5, color: '#2B2420' },
    ],
    margin: [0, 1.5, 0, 1.5],
  };
}

// Caixa com título (faixa clara) + conteúdo, borda inteira ao redor —
// mesmo "bloco" visual da NFS-e de referência (Prestador/Tomador de
// Serviços), um por seção (Oficina/Cliente/Veículo).
function receiptBoxedSection(title: string, rows: Content[]): Content {
  return {
    table: {
      widths: ['*'],
      body: [
        [
          {
            text: title.toUpperCase(),
            bold: true,
            fontSize: 10,
            color: '#2B2420',
            fillColor: '#F3DDCC',
            alignment: 'center',
            margin: [6, 4, 6, 4],
          },
        ],
        [{ stack: rows, margin: [8, 6, 8, 6] }],
      ],
    },
    layout: RECEIPT_BOX_LAYOUT,
    margin: [0, 0, 0, 10],
  };
}

// Caixa com borda reservando o espaço da logo quando a oficina ainda não
// tem uma cadastrada (Workshop.logo_url) — decisão confirmada com o
// usuário em 08/12/2026: o espaço aparece SEMPRE, preenchido ou não,
// igual a referência de NFS-e (que também reserva essa área mesmo numa
// nota sem logo de verdade).
const RECEIPT_LOGO_PLACEHOLDER: Content = {
  table: {
    widths: [56],
    body: [
      [
        {
          text: 'LOGO',
          fontSize: 7,
          bold: true,
          color: '#D2C1B0',
          alignment: 'center',
          margin: [0, 22, 0, 22],
        },
      ],
    ],
  },
  layout: RECEIPT_BOX_LAYOUT,
};

// Caixa do "Prestador de Serviços" (oficina) — mesmo papel de
// receiptBoxedSection, mas com uma coluna extra à esquerda pra logo da
// PRÓPRIA oficina — igual o espaço reservado pra logo do prestador na
// NFS-e de referência. Esse espaço aparece sempre (imagem de verdade
// quando a oficina já cadastrou uma, ou RECEIPT_LOGO_PLACEHOLDER
// enquanto não cadastra).
function receiptProviderSection(
  rows: Content[],
  logoDataUrl: string | null
): Content {
  const logoCell: Content = logoDataUrl
    ? { image: logoDataUrl, width: 56, fit: [56, 56] }
    : RECEIPT_LOGO_PLACEHOLDER;

  const body: Content = {
    columns: [logoCell, { stack: rows, width: '*', marginLeft: 10 }],
  };

  return {
    table: {
      widths: ['*'],
      body: [
        [
          {
            text: 'PRESTADOR DE SERVIÇOS',
            bold: true,
            fontSize: 10,
            color: '#2B2420',
            fillColor: '#F3DDCC',
            alignment: 'center',
            margin: [6, 4, 6, 4],
          },
        ],
        [{ ...body, margin: [8, 6, 8, 6] }],
      ],
    },
    layout: RECEIPT_BOX_LAYOUT,
    margin: [0, 0, 0, 10],
  };
}

// Caixa de itens — mesmo modelo da "Discriminação dos Serviços" da
// NFS-e de referência: uma faixa de título ocupando as 4 colunas, o
// cabeçalho das colunas logo abaixo, depois uma linha por item — tudo
// dentro da MESMA tabela com borda (não uma caixa + uma tabela
// separadas), igual ao original.
function receiptItemsBox(items: IServiceOrderReportDataItem[]): Content {
  const titleRow: TableCell[] = [
    {
      text: 'DISCRIMINAÇÃO DOS SERVIÇOS',
      colSpan: 4,
      bold: true,
      fontSize: 10,
      color: '#2B2420',
      fillColor: '#F3DDCC',
      alignment: 'center',
      margin: [6, 4, 6, 4],
    },
    {},
    {},
    {},
  ];

  const columnHeaderRow: TableCell[] = [
    'Item',
    'Qtd.',
    'Valor unit.',
    'Valor total',
  ].map((text) => ({
    text,
    bold: true,
    fontSize: 9.5,
    color: '#FFFFFF',
    fillColor: '#8A431F',
    margin: [4, 4, 4, 4],
  }));

  const itemRows: TableCell[][] = items.map((item) => [
    { text: item.name, fontSize: 9.5, margin: [4, 3, 4, 3] },
    {
      text: String(item.quantity),
      fontSize: 9.5,
      alignment: 'center' as const,
      margin: [4, 3, 4, 3],
    },
    {
      text: formatCurrencyBRL(Number(item.unit_price)),
      fontSize: 9.5,
      alignment: 'right' as const,
      margin: [4, 3, 4, 3],
    },
    {
      text: formatCurrencyBRL(Number(item.subtotal)),
      fontSize: 9.5,
      alignment: 'right' as const,
      margin: [4, 3, 4, 3],
    },
  ]);

  return {
    table: {
      widths: ['46%', '12%', '21%', '21%'],
      body: [titleRow, columnHeaderRow, ...itemRows],
    },
    layout: RECEIPT_BOX_LAYOUT,
    margin: [0, 0, 0, 10],
  };
}

// Faixa de valor total — mesmo papel de "VALOR TOTAL DA NOTA = R$ X" na
// NFS-e de referência (centralizada, em destaque), com a forma de
// pagamento logo abaixo, dentro da mesma caixa.
function receiptTotalBox(totalLabel: string, paymentLabel: string): Content {
  return {
    table: {
      widths: ['*'],
      body: [
        [
          {
            text: totalLabel,
            bold: true,
            fontSize: 12.5,
            alignment: 'center',
            fillColor: '#F2ECE5',
            color: '#2B2420',
            margin: [6, 6, 6, 2],
          },
        ],
        [
          {
            text: paymentLabel,
            fontSize: 9.5,
            alignment: 'center',
            color: '#6B5C50',
            fillColor: '#F2ECE5',
            margin: [6, 0, 6, 6],
          },
        ],
      ],
    },
    layout: RECEIPT_BOX_LAYOUT,
    margin: [0, 0, 0, 14],
  };
}

async function handleGenerateServiceReceipt(
  order: IServiceOrder,
  printWindow: Window | null
) {
  try {
    const response = await api.get(`/service-orders/${order.id}/report-data`);
    const data = response.data.service_order as IServiceOrderReportData;

    pdfMake.fonts = RECEIPT_PDF_FONTS;

    const header = headerReport(
      `COMPROVANTE DE SERVIÇO — ${data.order_code}`,
      data.workshop.name
    );

    // Só os métodos de pagamento já CONFIRMADOS (PAID) aparecem — um
    // pagamento PENDING não é "forma de pagamento" ainda de verdade (ver
    // mesmo critério PAID-only usado em Pagamentos, 08/12/2026).
    const paidMethods = Array.from(
      new Set(
        data.payments
          .filter((payment) => payment.status === 'PAID')
          .map((payment) => PAYMENT_METHOD_LABEL[payment.payment_method])
      )
    );

    // Logo da PRÓPRIA oficina (opcional) — ver fetchImageAsDataUrl acima.
    // Nunca bloqueia a geração: `null` em qualquer falha, o comprovante
    // sai sem a logo nesse caso.
    const workshopLogoDataUrl = data.workshop.logo_url
      ? await fetchImageAsDataUrl(data.workshop.logo_url)
      : null;

    const workshopAddressLine = formatReceiptAddress(data.workshop.address);
    const customerAddressLine = formatReceiptAddress(data.customer.address);

    const doc = docDefinitions({
      header,
      details: [
        receiptProviderSection(
          [
            receiptInfoRow('Nome', data.workshop.name),
            ...(data.workshop.cnpj
              ? [receiptInfoRow('CNPJ', data.workshop.cnpj)]
              : []),
            // Endereço sempre aparece (mesmo "—" vazio), igual a
            // referência de NFS-e — decisão confirmada com o usuário em
            // 08/12/2026, revertendo o "só mostra se preenchido" que as
            // outras linhas (CNPJ/telefone) ainda seguem.
            receiptInfoRow('Endereço', workshopAddressLine ?? ''),
            ...(data.workshop.phone
              ? [receiptInfoRow('Telefone', data.workshop.phone)]
              : []),
          ],
          workshopLogoDataUrl
        ),

        // Dados do veículo JUNTO do cliente, na mesma caixa "Tomador de
        // Serviços" — decisão confirmada com o usuário em 08/12/2026
        // (antes era uma caixa "Veículo" à parte).
        receiptBoxedSection('Tomador de Serviços', [
          receiptInfoRow('Nome', data.customer.name),
          ...(data.customer.document
            ? [receiptInfoRow('CPF/CNPJ', data.customer.document)]
            : []),
          receiptInfoRow('Endereço', customerAddressLine ?? ''),
          ...(data.customer.phone
            ? [receiptInfoRow('Telefone', data.customer.phone)]
            : []),
          ...(data.customer.email
            ? [receiptInfoRow('E-mail', data.customer.email)]
            : []),
          receiptInfoRow(
            'Veículo',
            `${data.vehicle.brand} ${data.vehicle.model}${
              data.vehicle.year ? ` ${data.vehicle.year}` : ''
            }`
          ),
          receiptInfoRow('Placa', data.vehicle.plate ?? '—'),
          receiptInfoRow(
            'Quilometragem',
            `${data.current_mileage.toLocaleString('pt-BR')} km`
          ),
        ]),

        receiptItemsBox(data.items),

        receiptTotalBox(
          `VALOR TOTAL: ${formatCurrencyBRL(Number(data.total_amount))}`,
          `Forma de pagamento: ${
            paidMethods.length > 0
              ? paidMethods.join(', ')
              : 'Ainda não confirmado'
          }`
        ),

        // Deixa explícito que NÃO é documento fiscal — ver comentário
        // grande acima deste bloco.
        {
          text: 'Este documento é um comprovante interno de serviço prestado — não substitui nota fiscal.',
          italics: true,
          fontSize: 9,
          color: '#6B5C50',
          alignment: 'center',
        },
      ],
      styles: stylesTable,
      haveFooter: true,
    });

    pdfMake.createPdf(doc).getBlob((blob) => {
      const url = URL.createObjectURL(blob);

      if (printWindow) {
        printWindow.location.href = url;
      } else {
        window.open(url, '_blank');
      }
    });
  } catch {
    printWindow?.close();

    toast.error('Não foi possível gerar o comprovante.');
  }
}

// Quilometragem 0 só faz sentido pra um veículo 0km (ano atual ou o
// seguinte, mesmo critério usado em clientes-veiculos, ver CLAUDE.md
// 02/12/2026) — pra qualquer ano anterior, é quase sempre erro de
// cadastro do veículo. Desde 03/12/2026 a quilometragem da OS nem é mais
// um campo do formulário de criar OS (ver comentário em
// createServiceOrderSchema, abaixo) — essa checagem virou um bloqueio
// de "o veículo está com dado inconsistente, corrija antes" (toast, sem
// campo pra apontar o erro), não mais uma validação de formulário — ver
// handleCreateServiceOrder mais abaixo.
const CURRENT_YEAR = new Date().getFullYear();

function isBrandNewVehicleYear(year: number | null): boolean {
  return year === CURRENT_YEAR || year === CURRENT_YEAR + 1;
}

// Mesmo racional de requiredCoercedNumber em produtos/clientes-veiculos —
// '' tem que virar "obrigatório", não "zero" (zod.coerce.number('') dá 0).
function requiredCoercedNumber(message: string) {
  return zod.preprocess(
    (value) => (value === '' ? undefined : value),
    zod.coerce
      .number({ invalid_type_error: message, required_error: message })
      .min(0, 'Não pode ser negativo')
  );
}

// Abas Dados/Peças e Serviços/Fotos do modal de detalhes — decisão
// confirmada com o usuário em 02/12/2026 (modal tinha tudo empilhado,
// sem deixar claro onde cada coisa estava); "Pagamentos" saiu de vez
// daqui em 03/12/2026 e virou a tela própria `/pagamentos`. Mesmo
// componente/estilo já usado nas abas Peças/Serviços de
// `/pecas-e-servicos` (Radix Tabs de verdade, não botões com estado
// local).
const tabTrigger = tv({
  base: '-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] font-bold text-text-muted transition-colors data-[state=active]:border-clay data-[state=active]:text-clay',
});

type IOrderDetailsTab = 'dados' | 'itens' | 'fotos';

// ============ SCHEMA: NOVA ORDEM DE SERVIÇO ============
// `currentMileage` NÃO é mais um campo deste formulário (pedido do
// usuário, 03/12/2026 — mesmo dia em que a quilometragem virou
// somente-leitura na aba Dados de uma OS já aberta, ver comentário em
// editServiceOrderSchema). A quilometragem registrada na OS é sempre
// `vehicle.current_mileage` do veículo escolhido, lida direto do
// cadastro do veículo (nunca digitada aqui) — ver
// `handleCreateServiceOrder`, que busca esse valor na hora de montar o
// corpo da requisição, e o bloco somente-leitura no JSX mais abaixo.
const createServiceOrderSchema = zod.object({
  customerId: zod.string().min(1, 'Selecione um cliente'),
  vehicleId: zod.string().min(1, 'Selecione um veículo'),
  customerComplaint: zod.string().trim().min(1, 'Descreva a queixa do cliente'),
  estimatedDeliveryDate: zod.string().optional(),
});
type ICreateServiceOrderFormData = zod.infer<typeof createServiceOrderSchema>;

// ============ SCHEMA: EDITAR DADOS DA OS (PUT /service-orders) ============
// `currentMileage` NÃO entra aqui (pedido do usuário, 03/12/2026) — esse
// dado "pertence" ao cadastro do veículo (Clientes & Veículos), não a
// cada OS individual; editar por aqui dava a entender errado que
// quilometragem é algo que muda OS a OS. O `PUT /service-orders` da API
// continua EXIGINDO esse campo no corpo (não é opcional lá), então
// `handleUpdateOrder` manda `selectedOrder.current_mileage` direto (o
// valor que já veio da OS, nunca editado pela pessoa) — ver mutationFn
// mais abaixo. O valor em si continua visível, só que somente-leitura,
// no bloco "Quilometragem (na abertura)" no topo da aba Dados (não
// duplicado aqui).
const editServiceOrderSchema = zod.object({
  customerComplaint: zod.string().trim().min(1, 'Descreva a queixa do cliente'),
  diagnosis: zod.string().optional(),
  estimatedDeliveryDate: zod.string().optional(),
});
type IEditServiceOrderFormData = zod.infer<typeof editServiceOrderSchema>;

// ============ SCHEMA: ADICIONAR PEÇA OU SERVIÇO (POST .../items) ============
const addItemSchema = zod.object({
  type: zod.enum(['PART', 'SERVICE']),
  itemId: zod.string().min(1, 'Selecione uma peça ou serviço'),
  quantity: requiredCoercedNumber('Quantidade é obrigatória').refine(
    (value) => value >= 1,
    'Quantidade mínima é 1'
  ),
});
type IAddItemFormData = zod.infer<typeof addItemSchema>;

// ============ SCHEMA: REGISTRAR FOTO DE CHECKLIST (POST .../checklist-photos) ============
// `phase` fica fora do schema de propósito — é a aba selecionada
// (Entrada/Saída) no momento do envio, não um campo do formulário (ver
// `checklistPhase` no componente). O arquivo em si também fica fora do
// schema do RHF — mesmo padrão já usado no admin-web-amip (museus/criar):
// estado local (`selectedPhotoFile`) em vez de `register`/`Controller`,
// já que nenhum componente deste projeto sabe lidar com
// `<input type='file'>` controlado ainda (primeiro upload de arquivo do
// projeto).
const ALLOWED_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_SIZE_BYTES = 5 * 1024 * 1024;

const uploadChecklistPhotoSchema = zod.object({
  category: zod.enum(CHECKLIST_PHOTO_CATEGORY_VALUES, {
    message: 'Selecione a categoria',
  }),
  caption: zod.string().optional(),
});
type IUploadChecklistPhotoFormData = zod.infer<
  typeof uploadChecklistPhotoSchema
>;

export default function OrdensDeServicoPage() {
  const queryClient = useQueryClient();
  const { data: workshop } = useWorkshop();
  const isPro = workshop?.subscription.plan === 'PRO';
  const {
    canCreateServiceOrder,
    canCancelServiceOrder,
    canSubmitUrgencyFeedback,
    canManageChecklistPhotos,
    canRegeneratePublicLink,
  } = usePermissions();

  const [cancelConfirmOrder, setCancelConfirmOrder] =
    useState<IServiceOrder | null>(null);

  const { mutate: changeStatusMutate, isPending: isChangingStatus } =
    useMutation({
      mutationFn: async ({
        id,
        status,
      }: {
        id: string;
        status: IOrderStatus;
      }) => {
        const response = await api.patch(`/service-orders/${id}/status`, {
          status,
        });

        return {
          serviceOrder: response.data.service_order as IServiceOrder,
          // Só presente quando a transição pedida esbarrou em falta de
          // estoque — a API já pôs a OS em AWAITING_PART sozinha em vez
          // do status pedido (ver "Aguardando peça automático" no
          // CLAUDE.md da API, 28/11/2026). Nunca mais dá 400 por isso.
          missingParts: response.data.missing_parts as
            | IMissingPart[]
            | undefined,
        };
      },
      onSuccess: ({ serviceOrder, missingParts }) => {
        queryClient.invalidateQueries({ queryKey: ['service-orders'] });

        if (missingParts && missingParts.length > 0) {
          const partsList = missingParts
            .map(
              (part) => `${part.part_name} (faltam ${part.missing_quantity})`
            )
            .join(', ');
          toast.warning(
            `Falta estoque — a OS foi pra "Aguardando peça": ${partsList}.`
          );
          return;
        }

        // Sem peça faltando — a OS foi pro status pedido de verdade
        // (ver mutationFn acima; `serviceOrder.status` já reflete isso).
        toast.success(
          `OS movida para "${ORDER_STATUS_LABEL[serviceOrder.status]}".`
        );
      },
      onError: (error) => {
        if (axios.isAxiosError(error) && error.response?.status === 400) {
          // `code` distingue o motivo de 400 desde 08/12/2026 (ver
          // CLAUDE.md da API, bloqueio de COMPLETED com saldo devedor) —
          // sem ele, cairia na mensagem genérica mesmo quando o problema
          // real é o veículo não poder ser liberado sem pagamento
          // completo. Mensagem própria com o valor exato que falta
          // receber, em vez da mensagem crua da API.
          if (error.response.data?.code === 'INSUFFICIENT_PAYMENT') {
            const remainingBalance = (error.response.data?.details
              ?.remaining_balance ?? 0) as number;
            toast.error(
              `Não é possível concluir a OS — ainda falta receber ${formatCurrencyBRL(remainingBalance)}. Confira em Pagamentos.`
            );
            return;
          }

          toast.error(
            'Essa transição de status não é permitida (ex.: orçamento sem item ainda).'
          );
          return;
        }

        toast.error('Não foi possível mudar o status da OS.');
      },
    });

  // FUNCTIONS (modal: nova OS)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [customerSearchInput, setCustomerSearchInput] = useState('');
  const [customerSearchParam, setCustomerSearchParam] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<ICustomer | null>(
    null
  );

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

  const {
    control: createControl,
    handleSubmit: handleCreateSubmit,
    reset: resetCreateForm,
    setValue: setCreateValue,
    watch: watchCreateValue,
  } = useForm<ICreateServiceOrderFormData>({
    resolver: zodResolver(createServiceOrderSchema),
    defaultValues: {
      customerId: '',
      vehicleId: '',
      customerComplaint: '',
      estimatedDeliveryDate: '',
    },
  });

  const { mutateAsync: createOrderMutate, isPending: isCreatingOrder } =
    useMutation({
      // `currentMileage` chega à parte, nunca do formulário (ver
      // handleCreateServiceOrder) — sempre o valor já cadastrado no
      // veículo escolhido.
      mutationFn: async (
        formData: ICreateServiceOrderFormData & { currentMileage: number }
      ) => {
        const response = await api.post('/service-orders', {
          customerId: formData.customerId,
          vehicleId: formData.vehicleId,
          currentMileage: formData.currentMileage,
          customerComplaint: formData.customerComplaint,
          estimatedDeliveryDate: formData.estimatedDeliveryDate
            ? new Date(formData.estimatedDeliveryDate).toISOString()
            : null,
        });

        return response.data.service_order as IServiceOrder;
      },
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['service-orders'] });
        toast.success('Ordem de serviço criada.');
        setIsCreateModalOpen(false);
      },
      onError: () => {
        toast.error('Não foi possível criar a ordem de serviço.');
      },
    });

  function closeCreateModal() {
    setIsCreateModalOpen(false);
    resetCreateForm({
      customerId: '',
      vehicleId: '',
      customerComplaint: '',
      estimatedDeliveryDate: '',
    });
    setSelectedCustomer(null);
    setCustomerSearchInput('');
    setCustomerSearchParam('');
  }

  const handleCreateServiceOrder: SubmitHandler<
    ICreateServiceOrderFormData
  > = async (formData) => {
    const vehicle = selectedCustomer?.vehicles.find(
      (item) => item.id === formData.vehicleId
    );

    if (!vehicle) {
      toast.error('Selecione um veículo válido.');
      return;
    }

    // Veículo com quilometragem 0 cadastrada, mas não é do ano atual/
    // seguinte — dado inconsistente no CADASTRO DO VEÍCULO (não dá mais
    // pra "corrigir aqui", já que o campo nem existe mais neste
    // formulário desde 03/12/2026). Bloqueia a criação da OS e manda a
    // pessoa corrigir o veículo primeiro, em vez de deixar passar um
    // valor que provavelmente está errado.
    if (!isBrandNewVehicleYear(vehicle.year) && vehicle.current_mileage === 0) {
      toast.error(
        `A quilometragem cadastrada pro veículo (${vehicle.plate ?? 'sem placa'}) está em 0 km, o que não é válido pra um veículo de ${vehicle.year} — corrija em Clientes & Veículos antes de abrir a OS.`
      );
      return;
    }

    try {
      await createOrderMutate({
        ...formData,
        currentMileage: vehicle.current_mileage,
      });
      closeCreateModal();
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };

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

  // Veículo escolhido no form — usado só pra MOSTRAR a quilometragem
  // (somente-leitura, ver JSX mais abaixo) e pra limpar o veículo
  // selecionado quando o cliente muda. A quilometragem em si nunca é
  // um campo do formulário (ver createServiceOrderSchema acima) — o
  // valor exibido aqui é lido direto do cadastro do veículo, sempre.
  const watchedVehicleId = watchCreateValue('vehicleId');
  const vehicleForMileageDisplay = selectedCustomer?.vehicles.find(
    (item) => item.id === watchedVehicleId
  );
  // END FUNCTIONS (modal: nova OS)

  // FUNCTIONS (lista de OS)
  // Única view desde 03/11/2026 — Quadro/Kanban removido (decisão
  // confirmada com o usuário: a Lista já cobria tudo que o board fazia,
  // com usabilidade melhor pra quem não pensa em "fluxo de colunas" no
  // dia a dia). Mesmo padrão de busca+paginação já usado em
  // Clientes/Peças e Serviços. Filtro rápido de status (`statusFilter`)
  // substitui a antiga página `/orcamentos` desde 28/11/2026 — ver
  // `STATUS_FILTER_GROUPS` acima.
  const [listSearchInput, setListSearchInput] = useState('');
  const [listSearchParam, setListSearchParam] = useState('');
  const [listPage, setListPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<IStatusFilter>('ALL');

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setListSearchParam(listSearchInput);
      setListPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [listSearchInput]);

  const { data: listData, isLoading: isLoadingList } = useServiceOrders({
    searchParam: listSearchParam,
    status: STATUS_FILTER_GROUPS[statusFilter],
    page: listPage,
    perPage: LIST_PER_PAGE,
  });

  function handleListStatusChange(order: IServiceOrder, status: IOrderStatus) {
    if (status === 'CANCELED') {
      // Ação destrutiva — confirma antes, mesmo padrão já usado pra
      // excluir cliente (ver CLAUDE.md, decisão de 02/11/2026).
      setCancelConfirmOrder(order);
      return;
    }

    changeStatusMutate({ id: order.id, status });
  }
  // END FUNCTIONS (lista de OS)

  // FUNCTIONS (modal: detalhes da OS)
  // Até 03/12/2026 esse modal inteiro (edição, itens, urgência por IA,
  // fotos de checklist e pagamentos) vivia num componente à parte,
  // `ServiceOrderDetailsModal` — extraído em 04/11/2026 porque, na
  // época, DUAS páginas (esta e a extinta `/orcamentos`) abriam o MESMO
  // modal pra MESMA entidade. `/orcamentos` foi removida em 28/11/2026
  // (virou o filtro `statusFilter` acima) e Pagamentos virou a tela
  // própria `/pagamentos` em 03/12/2026 — com só ESTA página usando o
  // modal, o motivo original de extrair deixou de existir (ver
  // CLAUDE.md), então ele voltou pra cá, mesmo padrão de
  // Clientes & Veículos/Peças e Serviços (tudo num `index.page.tsx` só).
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  // Lido sempre de dentro de `listData` (nunca um snapshot do clique) —
  // mesmo bug/correção já documentado no movimento de estoque de Peças e
  // Serviços (31/10/2026): sem isso, editar a OS ou adicionar um item não
  // atualizaria o que o modal já aberto mostra.
  const selectedOrder = selectedOrderId
    ? (listData?.serviceOrders.find((order) => order.id === selectedOrderId) ??
      null)
    : null;

  // Sempre volta pra aba "Dados" ao abrir uma OS diferente — sem isso, a
  // pessoa podia reabrir outra OS e cair direto numa aba que ficou
  // selecionada da OS anterior, sem ver o essencial primeiro.
  const [activeDetailsTab, setActiveDetailsTab] =
    useState<IOrderDetailsTab>('dados');

  useEffect(() => {
    setActiveDetailsTab('dados');
  }, [selectedOrderId]);

  function closeDetailsModal() {
    setSelectedOrderId(null);
  }

  // FUNCTIONS (comprovante de serviço — ver aba "Dados", mais abaixo)
  const [isGeneratingReceipt, setIsGeneratingReceipt] = useState(false);

  // FUNCTIONS (link público de acompanhamento — ver aba "Dados", mais
  // abaixo, e src/pages/acompanhar/[token]/index.page.tsx)
  const [isRegenerateLinkConfirmOpen, setIsRegenerateLinkConfirmOpen] =
    useState(false);

  const { mutate: regenerateLinkMutate, isPending: isRegeneratingLink } =
    useMutation({
      mutationFn: async (orderId: string) => {
        const response = await api.post(
          `/service-orders/${orderId}/public-link/regenerate`
        );
        return response.data.service_order as IServiceOrder;
      },
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['service-orders'] });
        toast.success('Link regenerado — o link antigo deixou de funcionar.');
        setIsRegenerateLinkConfirmOpen(false);
      },
      onError: () => {
        toast.error('Não foi possível regenerar o link. Tente novamente.');
      },
    });

  // FUNCTIONS (editar dados da OS)
  const {
    control: editControl,
    handleSubmit: handleEditSubmit,
    reset: resetEditForm,
  } = useForm<IEditServiceOrderFormData>({
    resolver: zodResolver(editServiceOrderSchema),
    // Bug real corrigido em 23/11/2026, achado testando com RECEPTIONIST/
    // MECHANIC: sem defaultValues, os campos nascem undefined (input não
    // controlado) e só recebem valor real no useEffect logo abaixo
    // (resetEditForm) — React avisa no console toda vez que o modal abre
    // ("changing an uncontrolled input to be controlled"). Mesmo padrão
    // já usado no form de criar OS, logo acima.
    defaultValues: {
      customerComplaint: '',
      diagnosis: '',
      estimatedDeliveryDate: '',
    },
  });

  useEffect(() => {
    if (!selectedOrder) {
      return;
    }

    resetEditForm({
      customerComplaint: selectedOrder.customer_complaint,
      diagnosis: selectedOrder.diagnosis ?? '',
      estimatedDeliveryDate: selectedOrder.estimated_delivery_date
        ? selectedOrder.estimated_delivery_date.slice(0, 10)
        : '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOrder?.id]);

  const { mutateAsync: updateOrderMutate, isPending: isUpdatingOrder } =
    useMutation({
      mutationFn: async (formData: IEditServiceOrderFormData) => {
        if (!selectedOrder) {
          throw new Error('Nenhuma OS selecionada.');
        }

        const response = await api.put('/service-orders', {
          id: selectedOrder.id,
          // Sempre o valor que já veio na OS, nunca editado pela pessoa
          // aqui — ver comentário em editServiceOrderSchema acima. A API
          // exige esse campo no corpo mesmo sem mudar.
          currentMileage: selectedOrder.current_mileage,
          customerComplaint: formData.customerComplaint,
          diagnosis: formData.diagnosis || null,
          estimatedDeliveryDate: formData.estimatedDeliveryDate
            ? new Date(formData.estimatedDeliveryDate).toISOString()
            : null,
        });

        return response.data.service_order as IServiceOrder;
      },
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['service-orders'] });
        toast.success('Ordem de serviço atualizada.');
      },
      onError: () => {
        toast.error('Não foi possível salvar as alterações.');
      },
    });

  const handleUpdateOrder: SubmitHandler<IEditServiceOrderFormData> = async (
    formData
  ) => {
    try {
      await updateOrderMutate(formData);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };
  // END FUNCTIONS (editar dados da OS)

  // FUNCTIONS (peças/serviços da OS — busca/seleção no catálogo)
  // O formulário de adicionar item nasce escondido (decisão confirmada
  // com o usuário em 02/12/2026, junto com a mudança pra abas) — "+
  // Adicionar item" revela o formulário no lugar de ficar sempre visível
  // embaixo da lista; fecha sozinho ao adicionar com sucesso (ver
  // handleAddItem) ou ao cancelar.
  const [isAddItemFormOpen, setIsAddItemFormOpen] = useState(false);
  const [itemSearchInput, setItemSearchInput] = useState('');
  const [itemSearchParam, setItemSearchParam] = useState('');
  const [selectedItemLabel, setSelectedItemLabel] = useState('');

  useEffect(() => {
    setIsAddItemFormOpen(false);
  }, [selectedOrderId]);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setItemSearchParam(itemSearchInput);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [itemSearchInput]);

  const { data: itemPartsData, isLoading: isLoadingItemParts } = useParts({
    page: 1,
    perPage: 8,
    searchParam: itemSearchParam,
  });
  const { data: itemServicesData, isLoading: isLoadingItemServices } =
    useServices({ page: 1, perPage: 8, searchParam: itemSearchParam });

  const {
    control: addItemControl,
    handleSubmit: handleAddItemSubmit,
    watch: watchAddItem,
    setValue: setAddItemValue,
    reset: resetAddItemForm,
  } = useForm<IAddItemFormData>({
    resolver: zodResolver(addItemSchema),
    defaultValues: { type: 'PART', itemId: '', quantity: 1 },
  });

  const addItemType = watchAddItem('type');

  const itemOptions: IComboboxOption[] =
    addItemType === 'PART'
      ? (itemPartsData?.parts ?? []).map((part: IPart) => ({
          value: part.id,
          label: part.name,
          description: `${part.sku} · ${formatCurrencyBRL(part.sale_price)}`,
        }))
      : (itemServicesData?.services ?? []).map((service: IService) => ({
          value: service.id,
          label: service.name,
          description: formatCurrencyBRL(service.default_price),
        }));

  const { mutateAsync: addItemMutate, isPending: isAddingItem } = useMutation({
    mutationFn: async (formData: IAddItemFormData) => {
      if (!selectedOrder) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.post(
        `/service-orders/${selectedOrder.id}/items`,
        {
          type: formData.type,
          partId: formData.type === 'PART' ? formData.itemId : undefined,
          serviceId: formData.type === 'SERVICE' ? formData.itemId : undefined,
          quantity: formData.quantity,
        }
      );

      return {
        serviceOrder: response.data.service_order as IServiceOrder,
        // Só presente quando a peça adicionada não tinha estoque
        // suficiente numa OS já em IN_PROGRESS/AWAITING_PART — a API já
        // moveu a OS pra AWAITING_PART sozinha em vez de bloquear (ver
        // "Aguardando peça automático" no CLAUDE.md da API, 28/11/2026).
        missingStockInfo: response.data.missing_stock_info as
          | {
              part_name: string;
              part_sku: string;
              missing_quantity: number;
            }
          | undefined,
        // Só presente (e sempre true) quando este item foi o 1º da OS e
        // ela estava em PENDING_QUOTE — a API já moveu a OS sozinha pra
        // AWAITING_APPROVAL (decisão confirmada com o usuário, 04/12/2026
        // — "1º item -> Aguardando aprovação automático", mesmo racional
        // de "Aguardando peça automático").
        autoMovedToAwaitingApproval: response.data
          .auto_moved_to_awaiting_approval as boolean | undefined,
        // Só presente quando a peça adicionada não tem estoque suficiente
        // numa OS ainda em PENDING_QUOTE/AWAITING_APPROVAL/APPROVED — nunca
        // bloqueia nem muda status (diferente de missingStockInfo acima),
        // é só um aviso pra equipe encomendar a peça com antecedência (ver
        // "Aviso de estoque insuficiente em qualquer status" no CLAUDE.md
        // da API, 05/12/2026).
        stockWarning: response.data.stock_warning as
          | {
              part_name: string;
              part_sku: string;
              missing_quantity: number;
            }
          | undefined,
      };
    },
    onSuccess: ({
      missingStockInfo,
      autoMovedToAwaitingApproval,
      stockWarning,
    }) => {
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });

      if (missingStockInfo) {
        toast.warning(
          `Item adicionado, mas falta estoque — a OS foi pra "Aguardando peça": ${missingStockInfo.part_name} (faltam ${missingStockInfo.missing_quantity}).`
        );
        return;
      }

      if (stockWarning && autoMovedToAwaitingApproval) {
        toast.warning(
          `Item adicionado — orçamento movido pra "Aguardando aprovação". Atenção: estoque insuficiente de ${stockWarning.part_name} (faltam ${stockWarning.missing_quantity}) — considere encomendar.`
        );
        return;
      }

      if (stockWarning) {
        toast.warning(
          `Item adicionado. Atenção: estoque insuficiente de ${stockWarning.part_name} (faltam ${stockWarning.missing_quantity}) — considere encomendar.`
        );
        return;
      }

      if (autoMovedToAwaitingApproval) {
        toast.success(
          'Item adicionado — orçamento movido pra "Aguardando aprovação".'
        );
        return;
      }

      toast.success('Item adicionado.');
    },
    onError: (error) => {
      if (axios.isAxiosError(error) && error.response?.status === 400) {
        // `code` distingue os 2 motivos de 400 desse endpoint desde
        // 06/12/2026 (ver api-argila-auto/CLAUDE.md, "Fotos de checklist
        // de ENTRADA obrigatórias") — sem ele, cairia sempre na mensagem
        // de estoque, mesmo quando o problema real é foto faltando.
        if (error.response.data?.code === 'MISSING_CHECKLIST_PHOTOS') {
          const missingCategories = (error.response.data?.details
            ?.missing_categories ?? []) as IChecklistPhotoCategory[];
          const labels = missingCategories
            .map((category) => CHECKLIST_PHOTO_CATEGORY_LABEL[category])
            .join(', ');
          toast.error(
            `Faltam fotos de entrada (${labels}) — registre na aba "Fotos" antes de adicionar o 1º item.`
          );
          return;
        }

        toast.error('Estoque insuficiente pra essa peça.');
        return;
      }

      toast.error('Não foi possível adicionar o item.');
    },
  });

  const handleAddItem: SubmitHandler<IAddItemFormData> = async (formData) => {
    try {
      await addItemMutate(formData);
      resetAddItemForm({ type: formData.type, itemId: '', quantity: 1 });
      setSelectedItemLabel('');
      setItemSearchInput('');
      setIsAddItemFormOpen(false);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };

  function handleCancelAddItem() {
    resetAddItemForm({ type: 'PART', itemId: '', quantity: 1 });
    setSelectedItemLabel('');
    setItemSearchInput('');
    setIsAddItemFormOpen(false);
  }

  const [itemToRemove, setItemToRemove] = useState<IServiceOrderItem | null>(
    null
  );
  const itemNames = useServiceOrderItemNames(selectedOrder?.items ?? []);

  const { mutate: removeItemMutate, isPending: isRemovingItem } = useMutation({
    mutationFn: async (item: IServiceOrderItem) => {
      if (!selectedOrder) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.delete(
        `/service-orders/${selectedOrder.id}/items/${item.id}`
      );

      return response.data.service_order as IServiceOrder;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });
      toast.success('Item removido.');
      setItemToRemove(null);
    },
    onError: () => {
      toast.error('Não foi possível remover o item.');
    },
  });
  // END FUNCTIONS (peças/serviços da OS)

  // FUNCTIONS (urgência por IA — feedback do mecânico)
  const {
    mutate: submitUrgencyFeedbackMutate,
    isPending: isSubmittingFeedback,
  } = useMutation({
    mutationFn: async (level: IUrgencyLevel) => {
      if (!selectedOrder) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.patch(
        `/service-orders/${selectedOrder.id}/urgency-feedback`,
        { level }
      );

      return response.data.service_order as IServiceOrder;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });
      toast.success('Feedback registrado.');
    },
    onError: () => {
      toast.error('Não foi possível registrar o feedback.');
    },
  });
  // END FUNCTIONS (urgência por IA)

  // FUNCTIONS (fotos de checklist)
  // Sem checagem de role pra LISTAR (GET .../checklist-photos) — os 3
  // papéis veem as fotos, igual à API. canManageChecklistPhotos só
  // controla as ações (registrar/apagar), ver utils/permissions.ts.
  const [checklistPhase, setChecklistPhase] =
    useState<IChecklistPhase>('CHECK_IN');
  const { data: checklistPhotos } = useServiceOrderChecklistPhotos(
    selectedOrder?.id,
    checklistPhase
  );

  useEffect(() => {
    setChecklistPhase('CHECK_IN');
  }, [selectedOrderId]);

  function getChecklistPhotoUrl(photo: IServiceOrderChecklistPhoto): string {
    return `${process.env.NEXT_PUBLIC_API_URL}${photo.photo_url}`;
  }

  const [selectedPhotoFile, setSelectedPhotoFile] = useState<File | null>(null);
  // Força o <input type='file'> a remontar (limpo) depois de um upload
  // com sucesso — React não controla `value` de input de arquivo por
  // segurança do navegador, então trocar a `key` é o jeito padrão de
  // "resetar" sem precisar de ref.
  const [photoFileInputKey, setPhotoFileInputKey] = useState(0);

  function handleSelectPhotoFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;

    if (file && !ALLOWED_PHOTO_MIME_TYPES.includes(file.type)) {
      toast.error(
        'Tipo de arquivo não aceito. Envie uma imagem JPEG, PNG ou WEBP.'
      );
      setSelectedPhotoFile(null);
      setPhotoFileInputKey((key) => key + 1);
      return;
    }

    if (file && file.size > MAX_PHOTO_SIZE_BYTES) {
      toast.error('Arquivo maior que 5MB.');
      setSelectedPhotoFile(null);
      setPhotoFileInputKey((key) => key + 1);
      return;
    }

    setSelectedPhotoFile(file);
  }

  const {
    control: uploadPhotoControl,
    handleSubmit: handleUploadPhotoSubmit,
    reset: resetUploadPhotoForm,
  } = useForm<IUploadChecklistPhotoFormData>({
    resolver: zodResolver(uploadChecklistPhotoSchema),
    defaultValues: {
      // '' força escolha ativa — mesmo truque de cast já usado pro campo
      // de papel em /equipe (nenhuma categoria é "mais provável" o
      // suficiente pra vir pré-selecionada).
      category: '' as unknown as IUploadChecklistPhotoFormData['category'],
      caption: '',
    },
  });

  const { mutateAsync: uploadPhotoMutate, isPending: isUploadingPhoto } =
    useMutation({
      mutationFn: async (formData: IUploadChecklistPhotoFormData) => {
        if (!selectedOrder) {
          throw new Error('Nenhuma OS selecionada.');
        }

        if (!selectedPhotoFile) {
          throw new Error('Nenhuma foto selecionada.');
        }

        const payload = new FormData();
        payload.append('phase', checklistPhase);
        payload.append('category', formData.category);
        if (formData.caption) {
          payload.append('caption', formData.caption);
        }
        payload.append('photo', selectedPhotoFile);

        await api.post(
          `/service-orders/${selectedOrder.id}/checklist-photos`,
          payload,
          { headers: { 'Content-Type': 'multipart/form-data' } }
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-checklist-photos', selectedOrder?.id],
        });
        toast.success('Foto registrada.');
      },
      onError: (error) => {
        // Os dois 400 alcançáveis por aqui (tipo/tamanho inválido) já são
        // bloqueados na validação do próprio input (handleSelectPhotoFile)
        // — este fallback é só pra algo inesperado passar por eles mesmo
        // assim (ex.: arquivo corrompido). Mensagem própria em vez da
        // mensagem crua da API (ver CLAUDE.md).
        if (axios.isAxiosError(error) && error.response?.status === 400) {
          toast.error(
            'Não foi possível enviar a foto — confira o tipo (JPEG/PNG/WEBP) e o tamanho (até 5MB).'
          );
          return;
        }

        toast.error('Não foi possível registrar a foto.');
      },
    });

  const handleUploadPhoto: SubmitHandler<
    IUploadChecklistPhotoFormData
  > = async (formData) => {
    if (!selectedPhotoFile) {
      toast.error('Selecione uma foto.');
      return;
    }

    try {
      await uploadPhotoMutate(formData);
      resetUploadPhotoForm({
        category: '' as unknown as IUploadChecklistPhotoFormData['category'],
        caption: '',
      });
      setSelectedPhotoFile(null);
      setPhotoFileInputKey((key) => key + 1);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };

  // Apagar foto PEDE confirmação — mesmo padrão de qualquer ação
  // destrutiva do projeto (remover item, excluir cliente, cancelar OS).
  const [photoToDelete, setPhotoToDelete] =
    useState<IServiceOrderChecklistPhoto | null>(null);

  const { mutate: deletePhotoMutate, isPending: isDeletingPhoto } = useMutation(
    {
      mutationFn: async () => {
        if (!selectedOrder || !photoToDelete) {
          throw new Error('Nenhuma foto selecionada.');
        }

        await api.delete(
          `/service-orders/${selectedOrder.id}/checklist-photos/${photoToDelete.id}`
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-checklist-photos', selectedOrder?.id],
        });
        toast.success('Foto apagada.');
        setPhotoToDelete(null);
      },
      onError: () => {
        toast.error('Não foi possível apagar a foto.');
      },
    }
  );
  // END FUNCTIONS (fotos de checklist)
  // END FUNCTIONS (modal: detalhes da OS)

  return (
    <AppShell
      title='Ordens de Serviço'
      subtitle='Todas as OS, do orçamento à entrega'
    >
      <Head>
        <title>Ordens de Serviço | ArgilaAuto</title>
      </Head>

      <div className='mt-5 rounded-[10px] border border-border bg-surface p-5'>
        <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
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

          {canCreateServiceOrder && (
            <button
              type='button'
              onClick={() => setIsCreateModalOpen(true)}
              className={buttonClassName('primary', 'w-auto px-5')}
            >
              <span className='inline-flex items-center gap-2'>
                <Plus size={18} />
                Nova Ordem de Serviço
              </span>
            </button>
          )}
        </div>

        <div className='mt-3'>
          <SegmentedControl
            options={[...STATUS_FILTER_OPTIONS]}
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value);
              setListPage(1);
            }}
          />
        </div>

        {!listData || listData.serviceOrders.length === 0 ? (
          <p className='mt-5 py-6 text-center text-text-muted'>
            {isLoadingList
              ? 'Carregando...'
              : listSearchParam
                ? 'Nenhuma OS encontrada pra essa busca.'
                : statusFilter !== 'ALL'
                  ? 'Nenhuma OS nesse filtro.'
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
                    <th className='pb-2 pr-3'>Urgência</th>
                    <th className='pb-2 pr-3'>Valor</th>
                    <th className='pb-2'>Mudar status</th>
                  </tr>
                </thead>
                <tbody>
                  {listData.serviceOrders.map((order) => {
                    const nextStatuses = getValidNextStatuses(
                      order.status,
                      canCancelServiceOrder,
                      order.items.some((item) => item.stock_deducted),
                      order.awaiting_part_target_status
                    );
                    const urgency = isPro ? order.ai_urgency_suggestion : null;
                    const isOverdue = isOrderOverdue(order);

                    return (
                      <tr
                        key={order.id}
                        onClick={() => setSelectedOrderId(order.id)}
                        className='cursor-pointer border-b border-border align-top last:border-0 hover:bg-surface-2'
                      >
                        <td className='py-2.5 pr-3'>
                          <div className='flex items-center gap-1.5 font-mono text-text-muted'>
                            {order.order_code}
                            <button
                              type='button'
                              title='Copiar link de acompanhamento pro cliente'
                              onClick={(event) => {
                                event.stopPropagation();
                                handleCopyTrackingLink(order);
                              }}
                              className='text-text-muted transition-colors hover:text-clay'
                            >
                              <Copy size={14} />
                            </button>
                          </div>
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
                        <td className='py-2.5 pr-3'>
                          <div>{order.customer.name}</div>
                          {order.customer_complaint && (
                            <div className='mt-0.5 max-w-[220px] truncate text-[12px] text-text-muted'>
                              {order.customer_complaint}
                            </div>
                          )}
                        </td>
                        <td className='py-2.5 pr-3'>
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
                          >
                            {ORDER_STATUS_LABEL[order.status]}
                          </span>
                          {order.items.length === 0 &&
                            order.status !== 'CANCELED' && (
                              <span
                                title='Sem item adicionado — não é possível avançar o status até adicionar pelo menos 1.'
                                className='mt-1 block w-fit rounded-full bg-warn-soft px-2 py-0.5 text-[10.5px] font-bold text-warn'
                              >
                                Sem item
                              </span>
                            )}
                        </td>
                        <td className='py-2.5 pr-3'>
                          {urgency ? (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${URGENCY_LEVEL_BADGE_CLASSNAME[urgency]}`}
                            >
                              {URGENCY_LEVEL_LABEL[urgency]}
                            </span>
                          ) : (
                            <span className='text-text-muted'>—</span>
                          )}
                        </td>
                        <td className='py-2.5 pr-3 font-mono'>
                          <div>
                            {order.total_amount > 0
                              ? formatCurrencyBRL(order.total_amount)
                              : '—'}
                          </div>
                          {order.estimated_delivery_date && (
                            <div
                              className={`mt-0.5 font-sans text-[11px] ${isOverdue ? 'font-bold text-crit' : 'text-text-muted'}`}
                            >
                              {isOverdue ? 'Atrasada ' : 'Previsão '}
                              {formatDeliveryDate(
                                order.estimated_delivery_date
                              )}
                            </div>
                          )}
                        </td>
                        <td className='py-2.5'>
                          <select
                            value=''
                            disabled={
                              nextStatuses.length === 0 || isChangingStatus
                            }
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) =>
                              handleListStatusChange(
                                order,
                                event.target.value as IOrderStatus
                              )
                            }
                            className='rounded-[7px] border border-border-strong bg-background px-2 py-1.5 text-[12px] text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-50'
                          >
                            <option value='' disabled>
                              {nextStatuses.length === 0
                                ? 'Status final'
                                : 'Mudar pra...'}
                            </option>
                            {nextStatuses.map((status) => (
                              <option key={status} value={status}>
                                {ORDER_STATUS_LABEL[status]}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* ===== CARDS (telas estreitas) — evita o scroll horizontal
                da tabela abaixo de 880px, mesmo padrão já usado em
                Clientes/Peças e Serviços. ===== */}
            <div className='mt-5 hidden max-[880px]:flex flex-col gap-3'>
              {listData.serviceOrders.map((order) => {
                const nextStatuses = getValidNextStatuses(
                  order.status,
                  canCancelServiceOrder,
                  order.items.some((item) => item.stock_deducted),
                  order.awaiting_part_target_status
                );
                const urgency = isPro ? order.ai_urgency_suggestion : null;
                const isOverdue = isOrderOverdue(order);

                return (
                  <div
                    key={order.id}
                    className='rounded-[10px] border border-border p-4'
                  >
                    {/* `<select>` abaixo não pode ficar dentro de
                        `<button>` (HTML inválido) — só a parte de cima
                        (sem elementos interativos) é clicável pra abrir
                        o modal de detalhes, mesmo padrão do antigo
                        KanbanCard (botão real, não `div` com `role`). */}
                    {/* Ícone de copiar fica FORA do <button> de abrir o
                        modal (mesmo motivo do <select> mais abaixo — não
                        pode ter elemento interativo dentro de <button>,
                        HTML inválido). */}
                    <div className='flex items-start justify-between gap-2'>
                      <button
                        type='button'
                        onClick={() => setSelectedOrderId(order.id)}
                        className='flex-1 text-left outline-none focus-visible:outline-2 focus-visible:outline-clay'
                      >
                        <div className='flex items-center gap-1.5'>
                          <span className='font-mono text-[11px] text-text-muted'>
                            {order.order_code}
                          </span>
                          <span
                            className={`shrink-0 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
                          >
                            {ORDER_STATUS_LABEL[order.status]}
                          </span>
                        </div>
                      </button>
                      <button
                        type='button'
                        title='Copiar link de acompanhamento pro cliente'
                        onClick={() => handleCopyTrackingLink(order)}
                        className='shrink-0 text-text-muted transition-colors hover:text-clay'
                      >
                        <Copy size={14} />
                      </button>
                    </div>

                    <button
                      type='button'
                      onClick={() => setSelectedOrderId(order.id)}
                      className='block w-full text-left outline-none focus-visible:outline-2 focus-visible:outline-clay'
                    >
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
                      {order.customer_complaint && (
                        <p className='mt-1 truncate text-[12.5px] text-text-muted'>
                          {order.customer_complaint}
                        </p>
                      )}
                      {order.items.length === 0 &&
                        order.status !== 'CANCELED' && (
                          <span
                            title='Sem item adicionado — não é possível avançar o status até adicionar pelo menos 1.'
                            className='mt-1.5 inline-flex rounded-full bg-warn-soft px-2 py-0.5 text-[10.5px] font-bold text-warn'
                          >
                            Sem item
                          </span>
                        )}
                    </button>

                    <div className='mt-3 flex items-center justify-between gap-2 border-t border-border pt-3'>
                      <div className='flex flex-col gap-1'>
                        <div className='flex items-center gap-2'>
                          {urgency && (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${URGENCY_LEVEL_BADGE_CLASSNAME[urgency]}`}
                            >
                              {URGENCY_LEVEL_LABEL[urgency]}
                            </span>
                          )}
                          <span className='font-mono font-semibold'>
                            {order.total_amount > 0
                              ? formatCurrencyBRL(order.total_amount)
                              : '—'}
                          </span>
                        </div>
                        {order.estimated_delivery_date && (
                          <span
                            className={`text-[11px] ${isOverdue ? 'font-bold text-crit' : 'text-text-muted'}`}
                          >
                            {isOverdue ? 'Atrasada ' : 'Previsão '}
                            {formatDeliveryDate(order.estimated_delivery_date)}
                          </span>
                        )}
                      </div>

                      <select
                        value=''
                        disabled={nextStatuses.length === 0 || isChangingStatus}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                        onChange={(event) =>
                          handleListStatusChange(
                            order,
                            event.target.value as IOrderStatus
                          )
                        }
                        className='rounded-[7px] border border-border-strong bg-background px-2 py-1.5 text-[12px] text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-50'
                      >
                        <option value='' disabled>
                          {nextStatuses.length === 0
                            ? 'Status final'
                            : 'Mudar pra...'}
                        </option>
                        {nextStatuses.map((status) => (
                          <option key={status} value={status}>
                            {ORDER_STATUS_LABEL[status]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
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

      {/* ============ MODAL: NOVA ORDEM DE SERVIÇO ============ */}
      <Dialog
        open={isCreateModalOpen}
        onOpenChange={(open) =>
          open ? setIsCreateModalOpen(true) : closeCreateModal()
        }
        title='Nova Ordem de Serviço'
        description='Abre uma OS em orçamento pra um cliente e veículo já cadastrados — itens podem ser adicionados depois, no diagnóstico.'
      >
        <form
          onSubmit={handleCreateSubmit(handleCreateServiceOrder)}
          noValidate
        >
          <ComboboxFormControl
            control={createControl}
            name='customerId'
            label='Cliente'
            placeholder='Buscar cliente...'
            searchPlaceholder='Nome ou documento...'
            emptyLabel='Nenhum cliente encontrado.'
            options={customerOptions}
            searchValue={customerSearchInput}
            onSearchChange={setCustomerSearchInput}
            isLoading={isLoadingCustomers}
            selectedLabel={selectedCustomer?.name}
            onSelect={(option) => {
              const customer = customersData?.customers.find(
                (item) => item.id === option.value
              );
              setSelectedCustomer(customer ?? null);
              setCreateValue('vehicleId', '');
            }}
          />

          <SelectPickerFormControl
            control={createControl}
            name='vehicleId'
            label='Veículo'
            placeholder={
              selectedCustomer
                ? 'Selecione o veículo'
                : 'Escolha um cliente primeiro'
            }
            data={vehicleOptions}
            disabled={!selectedCustomer}
          />

          {/* Somente-leitura desde 03/12/2026 (pedido do usuário) —
              mesmo motivo da aba Dados de uma OS já aberta: quilometragem
              pertence ao cadastro do veículo (Clientes & Veículos), não
              é algo que se digita aqui. Mostra o valor já cadastrado do
              veículo escolhido; pra mudar, edita o veículo antes de
              abrir a OS. */}
          <div>
            <label
              htmlFor='create-order-current-mileage'
              className='mt-4 mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'
            >
              Quilometragem atual
            </label>
            <input
              id='create-order-current-mileage'
              value={
                vehicleForMileageDisplay
                  ? `${vehicleForMileageDisplay.current_mileage.toLocaleString('pt-BR')} km`
                  : 'Selecione o veículo'
              }
              disabled
              className='w-full rounded-[9px] border border-border-strong bg-surface-2 px-3.5 py-2.5 text-sm text-text-muted outline-none'
            />
          </div>

          <TextareaFormControl
            control={createControl}
            name='customerComplaint'
            label='Queixa do cliente'
            placeholder='O que o cliente relatou...'
          />

          <InputFormControl
            control={createControl}
            name='estimatedDeliveryDate'
            label='Previsão de entrega (opcional)'
            type='date'
          />

          <div className='mt-5'>
            <Button type='submit' disabled={isCreatingOrder}>
              {isCreatingOrder ? 'Criando...' : 'Criar OS'}
            </Button>
          </div>
        </form>
      </Dialog>
      {/* ============ FIM MODAL: NOVA ORDEM DE SERVIÇO ============ */}

      {/* ============ MODAL: DETALHES DA OS ============ */}
      <Dialog
        open={selectedOrder !== null}
        onOpenChange={(open) => !open && closeDetailsModal()}
        title={selectedOrder?.order_code ?? ''}
        description={
          selectedOrder
            ? `${selectedOrder.vehicle.brand} ${selectedOrder.vehicle.model} · ${selectedOrder.customer.name}`
            : ''
        }
        size='lg'
      >
        {selectedOrder && (
          <RadixTabs.Root
            value={activeDetailsTab}
            onValueChange={(value) =>
              setActiveDetailsTab(value as IOrderDetailsTab)
            }
          >
            <RadixTabs.List className='flex gap-1 border-b border-border'>
              <RadixTabs.Trigger value='dados' className={tabTrigger()}>
                Dados
              </RadixTabs.Trigger>
              {/* Rótulo "Peças e Serviços" (antes "Itens", trocado em
                  03/12/2026 — pedido do usuário) — mesmo termo do menu
                  lateral, por consistência de vocabulário no app
                  inteiro. */}
              <RadixTabs.Trigger value='itens' className={tabTrigger()}>
                Peças e Serviços
              </RadixTabs.Trigger>
              <RadixTabs.Trigger value='fotos' className={tabTrigger()}>
                Fotos
              </RadixTabs.Trigger>
            </RadixTabs.List>

            {/* ===== ABA: DADOS ===== */}
            {/* `min-h-[420px]` nas 3 abas (ver as outras mais abaixo) —
                pedido do usuário (03/12/2026): sem isso, o modal
                encolhia/crescia toda vez que trocava de aba (cada
                RadixTabs.Content só ocupa a altura do próprio conteúdo),
                o que dava a impressão de "a tela ficou menor" quando na
                verdade só a aba ativa tinha pouco conteúdo (ex.: Peças e
                Serviços vazia). O valor é só um piso — aba com mais
                conteúdo que isso continua crescendo normalmente, com
                scroll do Dialog (`max-h-[85vh] overflow-y-auto`)
                cuidando do resto. */}
            <RadixTabs.Content value='dados'>
              <div className='mt-4 flex min-h-[420px] flex-col gap-5'>
                <div>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-1 text-[12px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[selectedOrder.status]}`}
                  >
                    {ORDER_STATUS_LABEL[selectedOrder.status]}
                  </span>
                  <p className='mt-1.5 text-[12px] text-text-muted'>
                    O status muda pelo seletor "Mudar status" na lista, não por
                    aqui.
                  </p>
                </div>

                <div className='grid grid-cols-2 gap-3 rounded-[9px] border border-border bg-surface-2 p-3 text-[13px]'>
                  <div>
                    <div className='text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      Veículo
                    </div>
                    <div className='font-mono'>
                      {selectedOrder.vehicle.plate ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className='text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      Quilometragem (na abertura)
                    </div>
                    <div>
                      {selectedOrder.current_mileage.toLocaleString('pt-BR')} km
                    </div>
                  </div>
                </div>

                {/* Link público de acompanhamento — decisão confirmada com
                    o usuário em 04/12/2026: o cliente usa esse link (sem
                    login) pra ver o orçamento e aprovar/recusar sozinho
                    (ver `getValidNextStatuses`, que por isso não oferece
                    mais APPROVED/REJECTED manual a partir de
                    AWAITING_APPROVAL). O destino do link é esta mesma
                    aplicação (`/acompanhar/[token]`) enquanto o app do
                    cliente final em React Native não existe — ver
                    `src/utils/publicTrackingLink.ts`. */}
                <div className='rounded-[9px] border border-border bg-surface-2 p-3'>
                  <div className='flex items-center justify-between gap-2'>
                    <span className='text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      Link de acompanhamento
                    </span>
                    {canRegeneratePublicLink && (
                      <button
                        type='button'
                        title='Gerar um link novo — o atual deixa de funcionar'
                        onClick={() => setIsRegenerateLinkConfirmOpen(true)}
                        className='flex items-center gap-1 text-[11.5px] font-bold text-text-muted transition-colors hover:text-clay'
                      >
                        <ArrowsClockwise size={13} />
                        Regenerar
                      </button>
                    )}
                  </div>
                  <div className='mt-1.5 flex items-center gap-2'>
                    <span className='truncate font-mono text-[12px] text-text-muted'>
                      {buildPublicTrackingUrl(
                        selectedOrder.public_tracking_token
                      )}
                    </span>
                    <button
                      type='button'
                      title='Copiar link'
                      onClick={() => handleCopyTrackingLink(selectedOrder)}
                      className='shrink-0 text-text-muted transition-colors hover:text-clay'
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                </div>

                {/* Comprovante de Serviço — NÃO é nota fiscal (ver
                    comentário grande em handleGenerateServiceReceipt,
                    acima neste arquivo). Disponível em qualquer status —
                    até uma OS em orçamento pode gerar um comprovante do
                    que já foi adicionado até agora. */}
                <div className='rounded-[9px] border border-border bg-surface-2 p-3'>
                  <div className='flex items-center justify-between gap-2'>
                    <span className='text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      Comprovante de serviço
                    </span>
                  </div>
                  <p className='mt-1 text-[12px] text-text-muted'>
                    Documento interno com os itens realizados — não é nota
                    fiscal.
                  </p>
                  <button
                    type='button'
                    disabled={isGeneratingReceipt}
                    onClick={async () => {
                      // Precisa ser a primeira coisa no handler, ainda de
                      // forma síncrona, pro navegador contar como parte
                      // do gesto de clique — mesmo padrão dos relatórios
                      // em PDF (ver /relatorios).
                      const printWindow = window.open('', '_blank');

                      setIsGeneratingReceipt(true);
                      await handleGenerateServiceReceipt(
                        selectedOrder,
                        printWindow
                      );
                      setIsGeneratingReceipt(false);
                    }}
                    className='mt-2 flex items-center gap-1.5 text-[11.5px] font-bold text-clay-deep transition-colors hover:text-clay disabled:cursor-not-allowed disabled:opacity-60'
                  >
                    <FileText size={14} />
                    {isGeneratingReceipt ? 'Gerando...' : 'Gerar comprovante'}
                  </button>
                </div>

                {isPro && (
                  <div className='rounded-[9px] border border-border bg-surface p-3'>
                    <div className='flex items-center gap-2'>
                      <Sparkle size={15} weight='fill' className='text-clay' />
                      <span className='text-[13px] font-bold'>
                        Urgência por IA
                      </span>
                      <span className='rounded-full bg-clay-soft px-2 py-0.5 text-[10.5px] font-extrabold uppercase tracking-wide text-clay-deep'>
                        Pro
                      </span>
                    </div>

                    {selectedOrder.ai_urgency_suggestion ? (
                      <>
                        <span
                          className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-bold ${URGENCY_LEVEL_BADGE_CLASSNAME[selectedOrder.ai_urgency_suggestion]}`}
                        >
                          {
                            URGENCY_LEVEL_LABEL[
                              selectedOrder.ai_urgency_suggestion
                            ]
                          }
                        </span>
                        {selectedOrder.ai_urgency_reason && (
                          <p className='mt-1.5 text-[12.5px] text-text-muted'>
                            {selectedOrder.ai_urgency_reason}
                          </p>
                        )}

                        {canSubmitUrgencyFeedback && (
                          <div className='mt-3'>
                            <p className='mb-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                              {selectedOrder.mechanic_urgency_feedback
                                ? 'Sua avaliação'
                                : 'Você concorda com essa urgência?'}
                            </p>
                            <div className='flex flex-wrap gap-1.5'>
                              {(
                                [
                                  'LOW',
                                  'MEDIUM',
                                  'HIGH',
                                  'CRITICAL',
                                ] as IUrgencyLevel[]
                              ).map((level) => (
                                <button
                                  key={level}
                                  type='button'
                                  disabled={isSubmittingFeedback}
                                  onClick={() =>
                                    submitUrgencyFeedbackMutate(level)
                                  }
                                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                                    selectedOrder.mechanic_urgency_feedback ===
                                    level
                                      ? URGENCY_LEVEL_BADGE_CLASSNAME[level]
                                      : 'bg-surface-2 text-text-muted hover:bg-border'
                                  }`}
                                >
                                  {URGENCY_LEVEL_LABEL[level]}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <p className='mt-2 text-[12.5px] text-text-muted'>
                        Ainda sem sugestão da IA pra essa OS.
                      </p>
                    )}
                  </div>
                )}

                <form onSubmit={handleEditSubmit(handleUpdateOrder)} noValidate>
                  {/* Campo de quilometragem removido daqui (03/12/2026,
                      pedido do usuário) — ver comentário em
                      editServiceOrderSchema, bem acima neste arquivo. O
                      valor continua visível, só leitura, no grid
                      "Quilometragem (na abertura)" logo no topo desta
                      aba. */}
                  <TextareaFormControl
                    control={editControl}
                    name='customerComplaint'
                    label='Queixa do cliente'
                  />
                  <TextareaFormControl
                    control={editControl}
                    name='diagnosis'
                    label='Diagnóstico (opcional)'
                  />
                  <InputFormControl
                    control={editControl}
                    name='estimatedDeliveryDate'
                    label='Previsão de entrega (opcional)'
                    type='date'
                  />

                  <div className='mt-4'>
                    <Button type='submit' disabled={isUpdatingOrder}>
                      {isUpdatingOrder ? 'Salvando...' : 'Salvar alterações'}
                    </Button>
                  </div>
                </form>
              </div>
            </RadixTabs.Content>

            {/* ===== ABA: PEÇAS E SERVIÇOS ===== */}
            <RadixTabs.Content value='itens'>
              <div className='mt-4 min-h-[420px]'>
                {/* Sem <h3> repetindo "Peças e Serviços" aqui — já é o
                    nome da própria aba, logo acima (mesmo padrão da aba
                    Fotos, que também não repete). */}
                <div className='flex items-center justify-end'>
                  {!isAddItemFormOpen && (
                    <button
                      type='button'
                      onClick={() => setIsAddItemFormOpen(true)}
                      className={buttonClassName('primary', '!w-auto px-5')}
                    >
                      <span className='inline-flex items-center gap-2'>
                        <Plus size={16} />
                        Adicionar item
                      </span>
                    </button>
                  )}
                </div>

                {selectedOrder.items.length === 0 ? (
                  <p className='mt-1.5 text-[12.5px] text-text-muted'>
                    Nenhum item adicionado ainda.
                  </p>
                ) : (
                  <div className='mt-2 flex flex-col gap-1.5'>
                    {selectedOrder.items.map((item) => (
                      <div
                        key={item.id}
                        className='flex items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-2 text-[12.5px]'
                      >
                        <div className='min-w-0'>
                          <p className='truncate font-semibold'>
                            {itemNames[item.part_id ?? item.service_id ?? ''] ??
                              'Carregando...'}
                          </p>
                          <p className='text-text-muted'>
                            {item.quantity}x{' '}
                            {formatCurrencyBRL(item.unit_price)}
                          </p>
                        </div>
                        <div className='flex shrink-0 items-center gap-2'>
                          <span className='font-mono font-semibold'>
                            {formatCurrencyBRL(item.subtotal)}
                          </span>
                          <button
                            type='button'
                            onClick={() => setItemToRemove(item)}
                            aria-label='Remover item'
                            className='text-text-muted transition-colors hover:text-crit'
                          >
                            <Trash size={14} />
                          </button>
                        </div>
                      </div>
                    ))}

                    <div className='mt-1 flex items-center justify-between border-t border-border pt-2 text-[13px] font-bold'>
                      <span>Total</span>
                      <span className='font-mono'>
                        {formatCurrencyBRL(selectedOrder.total_amount)}
                      </span>
                    </div>
                  </div>
                )}

                {isAddItemFormOpen && (
                  <form
                    onSubmit={handleAddItemSubmit(handleAddItem)}
                    noValidate
                    className='mt-3 rounded-[9px] border border-border bg-surface-2 p-3'
                  >
                    <Controller
                      control={addItemControl}
                      name='type'
                      render={({ field }) => (
                        <SegmentedControl
                          options={[
                            { value: 'PART', label: 'Peça' },
                            { value: 'SERVICE', label: 'Serviço' },
                          ]}
                          value={field.value}
                          onChange={(value) => {
                            field.onChange(value);
                            setAddItemValue('itemId', '');
                            setSelectedItemLabel('');
                            setItemSearchInput('');
                          }}
                        />
                      )}
                    />

                    <ComboboxFormControl
                      control={addItemControl}
                      name='itemId'
                      label={addItemType === 'PART' ? 'Peça' : 'Serviço'}
                      placeholder={
                        addItemType === 'PART'
                          ? 'Buscar peça...'
                          : 'Buscar serviço...'
                      }
                      searchPlaceholder='Nome...'
                      emptyLabel='Nenhum resultado.'
                      options={itemOptions}
                      searchValue={itemSearchInput}
                      onSearchChange={setItemSearchInput}
                      isLoading={
                        addItemType === 'PART'
                          ? isLoadingItemParts
                          : isLoadingItemServices
                      }
                      selectedLabel={selectedItemLabel}
                      onSelect={(option) => setSelectedItemLabel(option.label)}
                    />

                    <InputFormControl
                      control={addItemControl}
                      name='quantity'
                      label='Quantidade'
                      type='number'
                      min={1}
                    />

                    <div className='mt-4 flex items-center gap-3'>
                      <Button type='submit' disabled={isAddingItem}>
                        {isAddingItem ? 'Adicionando...' : 'Adicionar item'}
                      </Button>
                      <button
                        type='button'
                        onClick={handleCancelAddItem}
                        className='text-[12.5px] font-semibold text-text-muted hover:underline'
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </RadixTabs.Content>

            {/* ===== ABA: FOTOS ===== */}
            <RadixTabs.Content value='fotos'>
              <div className='mt-4 min-h-[420px]'>
                <SegmentedControl
                  options={[
                    { value: 'CHECK_IN', label: 'Entrada' },
                    { value: 'CHECK_OUT', label: 'Saída' },
                  ]}
                  value={checklistPhase}
                  onChange={setChecklistPhase}
                />

                {!checklistPhotos || checklistPhotos.length === 0 ? (
                  <p className='mt-2 text-[12.5px] text-text-muted'>
                    Nenhuma foto de{' '}
                    {CHECKLIST_PHASE_LABEL[checklistPhase].toLowerCase()}{' '}
                    registrada ainda.
                  </p>
                ) : (
                  <div className='mt-2 grid grid-cols-3 gap-2'>
                    {checklistPhotos.map((photo) => (
                      <div
                        key={photo.id}
                        className='relative overflow-hidden rounded-lg border border-border'
                      >
                        <a
                          href={getChecklistPhotoUrl(photo)}
                          target='_blank'
                          rel='noreferrer'
                        >
                          {/* biome-ignore lint/performance/noImgElement: next/image com style custom já deu hydration mismatch nesta base (ver CLAUDE.md, pegadinha #2) — plain <img> pra um grid de thumbnails simples. */}
                          <img
                            src={getChecklistPhotoUrl(photo)}
                            alt={CHECKLIST_PHOTO_CATEGORY_LABEL[photo.category]}
                            className='aspect-square w-full object-cover'
                          />
                        </a>
                        <div className='absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-black/60 px-1.5 py-1'>
                          <span className='truncate text-[10.5px] font-semibold text-white'>
                            {CHECKLIST_PHOTO_CATEGORY_LABEL[photo.category]}
                          </span>
                          {canManageChecklistPhotos && (
                            <button
                              type='button'
                              onClick={() => setPhotoToDelete(photo)}
                              aria-label='Apagar foto'
                              className='shrink-0 text-white transition-colors hover:text-crit'
                            >
                              <Trash size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {canManageChecklistPhotos && (
                  <form
                    onSubmit={handleUploadPhotoSubmit(handleUploadPhoto)}
                    noValidate
                    className='mt-3 rounded-[9px] border border-border bg-surface-2 p-3'
                  >
                    <SelectPickerFormControl
                      control={uploadPhotoControl}
                      name='category'
                      label='Categoria'
                      placeholder='Selecione'
                      data={CHECKLIST_PHOTO_CATEGORY_OPTIONS}
                    />

                    <InputFormControl
                      control={uploadPhotoControl}
                      name='caption'
                      label='Legenda (opcional)'
                    />

                    <div className='mt-3'>
                      <label
                        htmlFor='checklist-photo-file'
                        className='mb-1.5 block text-[12.5px] font-semibold text-text'
                      >
                        Foto ({CHECKLIST_PHASE_LABEL[checklistPhase]})
                      </label>
                      <input
                        id='checklist-photo-file'
                        key={photoFileInputKey}
                        type='file'
                        accept='image/jpeg,image/png,image/webp'
                        onChange={handleSelectPhotoFile}
                        className='block w-full text-[12.5px] text-text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-clay file:px-3 file:py-1.5 file:text-[12.5px] file:font-bold file:text-white'
                      />
                    </div>

                    <div className='mt-4'>
                      <Button type='submit' disabled={isUploadingPhoto}>
                        {isUploadingPhoto ? 'Enviando...' : 'Registrar foto'}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            </RadixTabs.Content>
          </RadixTabs.Root>
        )}
      </Dialog>
      {/* ============ FIM MODAL: DETALHES DA OS ============ */}

      <AlertDialog
        open={cancelConfirmOrder !== null}
        onOpenChange={(open) => !open && setCancelConfirmOrder(null)}
        title='Cancelar ordem de serviço?'
        description={`A OS ${cancelConfirmOrder?.order_code ?? ''} será cancelada — peças já baixadas do estoque voltam automaticamente. Essa ação não pode ser desfeita.`}
        confirmLabel='Cancelar OS'
        confirmLoadingLabel='Cancelando...'
        cancelLabel='Voltar'
        tone='destructive'
        isLoading={isChangingStatus}
        onConfirm={() => {
          if (!cancelConfirmOrder) {
            return;
          }

          changeStatusMutate(
            { id: cancelConfirmOrder.id, status: 'CANCELED' },
            { onSuccess: () => setCancelConfirmOrder(null) }
          );
        }}
      />

      <AlertDialog
        open={itemToRemove !== null}
        onOpenChange={(open) => !open && setItemToRemove(null)}
        title='Remover item?'
        description={`"${
          itemToRemove
            ? (itemNames[
                itemToRemove.part_id ?? itemToRemove.service_id ?? ''
              ] ?? 'Este item')
            : ''
        }" será removido da OS${
          itemToRemove?.stock_deducted
            ? ' — o estoque já baixado volta automaticamente'
            : ''
        }.`}
        confirmLabel='Remover'
        confirmLoadingLabel='Removendo...'
        tone='destructive'
        isLoading={isRemovingItem}
        onConfirm={() => {
          if (itemToRemove) {
            removeItemMutate(itemToRemove);
          }
        }}
      />

      <AlertDialog
        open={isRegenerateLinkConfirmOpen}
        onOpenChange={setIsRegenerateLinkConfirmOpen}
        title='Regenerar o link de acompanhamento?'
        description='Um link novo é gerado e o atual deixa de funcionar — se você já mandou o link antigo pro cliente, mande o novo de novo depois disso.'
        confirmLabel='Regenerar'
        confirmLoadingLabel='Regenerando...'
        isLoading={isRegeneratingLink}
        onConfirm={() => {
          if (selectedOrder) {
            regenerateLinkMutate(selectedOrder.id);
          }
        }}
      />

      <AlertDialog
        open={photoToDelete !== null}
        onOpenChange={(open) => !open && setPhotoToDelete(null)}
        title='Apagar foto?'
        description={
          photoToDelete
            ? `Foto de "${CHECKLIST_PHOTO_CATEGORY_LABEL[photoToDelete.category]}" (${CHECKLIST_PHASE_LABEL[photoToDelete.phase]}) será apagada do checklist.`
            : ''
        }
        tone='destructive'
        confirmLabel='Apagar'
        confirmLoadingLabel='Apagando...'
        isLoading={isDeletingPhoto}
        onConfirm={() => deletePhotoMutate()}
      />
    </AppShell>
  );
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    props: {},
  };
});
