import { zodResolver } from '@hookform/resolvers/zod';
import * as RadixTabs from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { Plus, Sparkle, Trash } from 'phosphor-react';
import { ChangeEvent, useEffect, useState } from 'react';
import { Controller, SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { tv } from 'tailwind-variants';
import { z as zod } from 'zod';

import { Dialog } from '@/components/Dialog';
import { AlertDialog } from '@/components/Form/AlertDialog';
import { Button } from '@/components/Form/Button';
import { IComboboxOption } from '@/components/Form/Combobox';
import { ComboboxFormControl } from '@/components/Form/ComboboxFormControl';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { SelectPickerFormControl } from '@/components/Form/SelectPickerFormControl';
import { Textarea } from '@/components/Form/Textarea';
import { TextareaFormControl } from '@/components/Form/TextareaFormControl';
import { SegmentedControl } from '@/components/SegmentedControl';
import {
  IServiceOrderChecklistPhoto,
  useServiceOrderChecklistPhotos,
} from '@/hooks/serviceOrderChecklistPhotos';
import { IPart, useParts } from '@/hooks/parts';
import {
  IServiceOrderPayment,
  useServiceOrderPayments,
} from '@/hooks/serviceOrderPayments';
import { IService, useServices } from '@/hooks/services';
import {
  IServiceOrder,
  IServiceOrderItem,
  IUrgencyLevel,
  useServiceOrderItemNames,
} from '@/hooks/serviceOrders';
import { useWorkshop } from '@/hooks/workshop';
import { api } from '@/lib/apiClient';
import {
  CHECKLIST_PHASE_LABEL,
  CHECKLIST_PHOTO_CATEGORY_LABEL,
  CHECKLIST_PHOTO_CATEGORY_OPTIONS,
  CHECKLIST_PHOTO_CATEGORY_VALUES,
  IChecklistPhase,
} from '@/utils/checklistPhoto';
import {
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
import {
  URGENCY_LEVEL_BADGE_CLASSNAME,
  URGENCY_LEVEL_LABEL,
} from '@/utils/urgencyLevel';

const SEARCH_DEBOUNCE_MS = 400;

// Abas Dados/Itens/Pagamentos/Fotos — decisão confirmada com o usuário em
// 02/12/2026: o modal tinha tudo empilhado (status, veículo, urgência por
// IA, form de editar, itens, pagamentos, fotos), rolando uma tela só e
// sem deixar claro onde cada coisa estava. Mesmo componente/estilo já
// usado nas abas Peças/Serviços de `/produtos` (Radix Tabs de verdade,
// não botões com estado local).
const tabTrigger = tv({
  base: '-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] font-bold text-text-muted transition-colors data-[state=active]:border-clay data-[state=active]:text-clay',
});

type IOrderDetailsTab = 'dados' | 'itens' | 'pagamentos' | 'fotos';

function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

// Mesmo racional de requiredCoercedNumber em produtos/clientes-veiculos/
// ordens-de-servico (criar OS) — '' tem que virar "obrigatório", não
// "zero" (zod.coerce.number('') dá 0).
function requiredCoercedNumber(message: string) {
  return zod.preprocess(
    (value) => (value === '' ? undefined : value),
    zod.coerce
      .number({ invalid_type_error: message, required_error: message })
      .min(0, 'Não pode ser negativo')
  );
}

// ============ SCHEMA: EDITAR DADOS DA OS (PUT /service-orders) ============
const editServiceOrderSchema = zod.object({
  currentMileage: requiredCoercedNumber('Quilometragem é obrigatória'),
  customerComplaint: zod.string().trim().min(1, 'Descreva a queixa do cliente'),
  diagnosis: zod.string().optional(),
  estimatedDeliveryDate: zod.string().optional(),
});
type IEditServiceOrderFormData = zod.infer<typeof editServiceOrderSchema>;

// ============ SCHEMA: ADICIONAR ITEM (POST .../items) ============
const addItemSchema = zod.object({
  type: zod.enum(['PART', 'SERVICE']),
  itemId: zod.string().min(1, 'Selecione uma peça ou serviço'),
  quantity: requiredCoercedNumber('Quantidade é obrigatória').refine(
    (value) => value >= 1,
    'Quantidade mínima é 1'
  ),
});
type IAddItemFormData = zod.infer<typeof addItemSchema>;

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

// ============ SCHEMA: REGISTRAR FOTO DE CHECKLIST (POST .../checklist-photos) ============
// `phase` fica fora do schema de propósito — é a aba selecionada
// (Entrada/Saída) no momento do envio, não um campo do formulário (ver
// `checklistPhase` no componente). O arquivo em si também fica fora do
// schema do RHF — mesmo padrão já usado no admin-web-amip (museus/criar):
// estado local (`selectedFile`) em vez de `register`/`Controller`, já que
// nenhum componente deste projeto sabe lidar com `<input type='file'>`
// controlado ainda (primeiro upload de arquivo do projeto).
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
// ============ FIM SCHEMA: REGISTRAR FOTO DE CHECKLIST ============

interface IServiceOrderDetailsModalProps {
  order: IServiceOrder | null;
  onClose: () => void;
}

// Extraído de `ordens-de-servico/index.page.tsx` em 04/11/2026, ao criar
// `/orcamentos` (decisão confirmada com o usuário: separar num componente
// próprio em vez de duplicar, já que as duas telas abrem o MESMO modal
// pra MESMA entidade — ServiceOrder). Quem usa só precisa passar a OS
// selecionada (de dentro da própria lista/query da tela, pelo mesmo
// motivo documentado abaixo em `order`) e uma função pra fechar — todo o
// resto (edição, itens, urgência por IA) vive aqui dentro.
//
// IMPORTANTE pra quem usa este componente: `order` deve vir sempre lido
// de dentro dos dados da lista da própria tela (ex.:
// `listData?.serviceOrders.find(...)`), nunca guardado como snapshot do
// clique — mesmo bug/correção já documentado no movimento de estoque de
// Produtos (31/10/2026): sem isso, editar a OS ou adicionar um item não
// atualizaria o que o modal já aberto mostra.
export function ServiceOrderDetailsModal({
  order,
  onClose,
}: IServiceOrderDetailsModalProps) {
  const queryClient = useQueryClient();
  const { data: workshop } = useWorkshop();
  const isPro = workshop?.subscription.plan === 'PRO';
  const {
    canSubmitUrgencyFeedback,
    canManagePayments,
    canManageChecklistPhotos,
  } = usePermissions();

  // Sempre volta pra aba "Dados" ao abrir uma OS diferente — sem isso, a
  // pessoa podia reabrir outra OS e cair direto em "Pagamentos" (aba que
  // ficou selecionada da última vez), sem ver o essencial primeiro.
  const [activeTab, setActiveTab] = useState<IOrderDetailsTab>('dados');

  useEffect(() => {
    setActiveTab('dados');
  }, [order?.id]);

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
    // já usado no form de criar OS (ordens-de-servico/index.page.tsx),
    // que já tinha defaultValues desde o início.
    defaultValues: {
      currentMileage: '' as unknown as number,
      customerComplaint: '',
      diagnosis: '',
      estimatedDeliveryDate: '',
    },
  });

  useEffect(() => {
    if (!order) {
      return;
    }

    resetEditForm({
      currentMileage: order.current_mileage,
      customerComplaint: order.customer_complaint,
      diagnosis: order.diagnosis ?? '',
      estimatedDeliveryDate: order.estimated_delivery_date
        ? order.estimated_delivery_date.slice(0, 10)
        : '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);

  const { mutateAsync: updateOrderMutate, isPending: isUpdatingOrder } =
    useMutation({
      mutationFn: async (formData: IEditServiceOrderFormData) => {
        if (!order) {
          throw new Error('Nenhuma OS selecionada.');
        }

        const response = await api.put('/service-orders', {
          id: order.id,
          currentMileage: formData.currentMileage,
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

  // FUNCTIONS (itens — busca/seleção de peça ou serviço do catálogo)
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
  }, [order?.id]);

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
      if (!order) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.post(`/service-orders/${order.id}/items`, {
        type: formData.type,
        partId: formData.type === 'PART' ? formData.itemId : undefined,
        serviceId: formData.type === 'SERVICE' ? formData.itemId : undefined,
        quantity: formData.quantity,
      });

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
      };
    },
    onSuccess: ({ missingStockInfo }) => {
      queryClient.invalidateQueries({ queryKey: ['service-orders'] });

      if (missingStockInfo) {
        toast.warning(
          `Item adicionado, mas falta estoque — a OS foi pra "Aguardando peça": ${missingStockInfo.part_name} (faltam ${missingStockInfo.missing_quantity}).`
        );
        return;
      }

      toast.success('Item adicionado.');
    },
    onError: (error) => {
      if (axios.isAxiosError(error) && error.response?.status === 400) {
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
  const itemNames = useServiceOrderItemNames(order?.items ?? []);

  const { mutate: removeItemMutate, isPending: isRemovingItem } = useMutation({
    mutationFn: async (item: IServiceOrderItem) => {
      if (!order) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.delete(
        `/service-orders/${order.id}/items/${item.id}`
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
  // END FUNCTIONS (itens)

  // FUNCTIONS (urgência por IA — feedback do mecânico)
  const {
    mutate: submitUrgencyFeedbackMutate,
    isPending: isSubmittingFeedback,
  } = useMutation({
    mutationFn: async (level: IUrgencyLevel) => {
      if (!order) {
        throw new Error('Nenhuma OS selecionada.');
      }

      const response = await api.patch(
        `/service-orders/${order.id}/urgency-feedback`,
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

  // FUNCTIONS (pagamentos)
  // Sem checagem de role pra LISTAR (GET .../payments) — os 3 papéis
  // veem o histórico, igual à API. canManagePayments só controla as
  // ações (registrar/confirmar/cancelar), ver utils/permissions.ts.
  const { data: payments } = useServiceOrderPayments(order?.id);

  // Saldo devedor calculado no front a partir do total da OS (itens) e
  // da soma dos pagamentos NÃO-cancelados — a API não devolve esse
  // cálculo pronto (ver GET .../payments no openapi.yaml, "sem cálculo
  // de saldo devedor na resposta"). Usado tanto pro resumo quanto pra
  // montar a mensagem de erro de "valor maior que o saldo devedor" sem
  // mostrar a mensagem crua da API (ver CLAUDE.md).
  const paidAmount = (payments ?? [])
    .filter((payment) => payment.status !== 'CANCELED')
    .reduce((sum, payment) => sum + payment.amount, 0);
  const remainingBalance = order ? order.total_amount - paidAmount : 0;

  const {
    control: paymentControl,
    handleSubmit: handleRegisterPaymentSubmit,
    reset: resetPaymentForm,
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

  const {
    mutateAsync: registerPaymentMutate,
    isPending: isRegisteringPayment,
  } = useMutation({
    mutationFn: async ({ amount, paymentMethod }: IRegisterPaymentFormData) => {
      if (!order) {
        throw new Error('Nenhuma OS selecionada.');
      }

      await api.post(`/service-orders/${order.id}/payments`, {
        amount,
        paymentMethod,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['service-order-payments', order?.id],
      });
      toast.success('Pagamento registrado.');
    },
    onError: (error) => {
      // O único 400 alcançável por aqui é o de saldo devedor — o de "OS
      // cancelada" nunca acontece, porque o formulário já some nesse
      // caso (ver JSX abaixo). Mensagem própria com o valor certo em
      // vez da mensagem crua da API (ver CLAUDE.md).
      if (axios.isAxiosError(error) && error.response?.status === 400) {
        toast.error(
          `O valor informado é maior que o saldo devedor (${formatCurrencyBRL(remainingBalance)}).`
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
  // confirmada com o usuário: não é destrutiva, só avança o pagamento,
  // mesmo racional de mudar o status da OS pelo seletor (sem popup).
  // `variables` guarda o pagamento em voo, pra desabilitar só o botão
  // daquela linha (não a lista inteira) enquanto a chamada está em voo.
  const {
    mutate: confirmPaymentMutate,
    isPending: isConfirmingPayment,
    variables: confirmingPayment,
  } = useMutation({
    mutationFn: async (payment: IServiceOrderPayment) => {
      if (!order) {
        throw new Error('Nenhuma OS selecionada.');
      }

      await api.post(
        `/service-orders/${order.id}/payments/${payment.id}/confirm`
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['service-order-payments', order?.id],
      });
      toast.success('Pagamento confirmado.');
    },
    onError: () => {
      toast.error('Não foi possível confirmar o pagamento.');
    },
  });

  // Cancelar/estornar (→ CANCELED) PEDE confirmação — decisão confirmada
  // com o usuário, mesmo padrão de ação destrutiva (remover item, excluir
  // cliente) já usado no projeto. `cancellationReason` é um campo extra
  // opcional dentro do próprio AlertDialog (primeiro uso deste componente
  // que colhe um dado além de confirmar — ver Form/AlertDialog).
  const [paymentToCancel, setPaymentToCancel] =
    useState<IServiceOrderPayment | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');

  const { mutate: cancelPaymentMutate, isPending: isCancelingPayment } =
    useMutation({
      mutationFn: async () => {
        if (!order || !paymentToCancel) {
          throw new Error('Nenhum pagamento selecionado.');
        }

        await api.post(
          `/service-orders/${order.id}/payments/${paymentToCancel.id}/cancel`,
          { cancellationReason: cancellationReason.trim() || undefined }
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-payments', order?.id],
        });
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
  // END FUNCTIONS (pagamentos)

  // FUNCTIONS (fotos de checklist)
  // Sem checagem de role pra LISTAR (GET .../checklist-photos) — os 3
  // papéis veem as fotos, igual à API. canManageChecklistPhotos só
  // controla as ações (registrar/apagar), ver utils/permissions.ts.
  const [checklistPhase, setChecklistPhase] =
    useState<IChecklistPhase>('CHECK_IN');
  const { data: checklistPhotos } = useServiceOrderChecklistPhotos(
    order?.id,
    checklistPhase
  );

  useEffect(() => {
    setChecklistPhase('CHECK_IN');
  }, [order?.id]);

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
      // de forma de pagamento acima.
      category: '' as unknown as IUploadChecklistPhotoFormData['category'],
      caption: '',
    },
  });

  const { mutateAsync: uploadPhotoMutate, isPending: isUploadingPhoto } =
    useMutation({
      mutationFn: async (formData: IUploadChecklistPhotoFormData) => {
        if (!order) {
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
          `/service-orders/${order.id}/checklist-photos`,
          payload,
          { headers: { 'Content-Type': 'multipart/form-data' } }
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-checklist-photos', order?.id],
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
  // destrutiva do projeto (remover item, excluir cliente, cancelar/
  // estornar pagamento).
  const [photoToDelete, setPhotoToDelete] =
    useState<IServiceOrderChecklistPhoto | null>(null);

  const { mutate: deletePhotoMutate, isPending: isDeletingPhoto } = useMutation(
    {
      mutationFn: async () => {
        if (!order || !photoToDelete) {
          throw new Error('Nenhuma foto selecionada.');
        }

        await api.delete(
          `/service-orders/${order.id}/checklist-photos/${photoToDelete.id}`
        );
      },
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: ['service-order-checklist-photos', order?.id],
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

  return (
    <>
      <Dialog
        open={order !== null}
        onOpenChange={(open) => !open && onClose()}
        title={order?.order_code ?? ''}
        description={
          order
            ? `${order.vehicle.brand} ${order.vehicle.model} · ${order.customer.name}`
            : ''
        }
        size='lg'
      >
        {order && (
          <RadixTabs.Root
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as IOrderDetailsTab)}
          >
            <RadixTabs.List className='flex gap-1 border-b border-border'>
              <RadixTabs.Trigger value='dados' className={tabTrigger()}>
                Dados
              </RadixTabs.Trigger>
              <RadixTabs.Trigger value='itens' className={tabTrigger()}>
                Itens
              </RadixTabs.Trigger>
              <RadixTabs.Trigger value='pagamentos' className={tabTrigger()}>
                Pagamentos
              </RadixTabs.Trigger>
              <RadixTabs.Trigger value='fotos' className={tabTrigger()}>
                Fotos
              </RadixTabs.Trigger>
            </RadixTabs.List>

            {/* ===== ABA: DADOS ===== */}
            <RadixTabs.Content value='dados'>
              <div className='mt-4 flex flex-col gap-5'>
                <div>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-1 text-[12px] font-bold ${ORDER_STATUS_BADGE_CLASSNAME[order.status]}`}
                  >
                    {ORDER_STATUS_LABEL[order.status]}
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
                      {order.vehicle.plate ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className='text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      Quilometragem (na abertura)
                    </div>
                    <div>
                      {order.current_mileage.toLocaleString('pt-BR')} km
                    </div>
                  </div>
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

                    {order.ai_urgency_suggestion ? (
                      <>
                        <span
                          className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-bold ${URGENCY_LEVEL_BADGE_CLASSNAME[order.ai_urgency_suggestion]}`}
                        >
                          {URGENCY_LEVEL_LABEL[order.ai_urgency_suggestion]}
                        </span>
                        {order.ai_urgency_reason && (
                          <p className='mt-1.5 text-[12.5px] text-text-muted'>
                            {order.ai_urgency_reason}
                          </p>
                        )}

                        {canSubmitUrgencyFeedback && (
                          <div className='mt-3'>
                            <p className='mb-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                              {order.mechanic_urgency_feedback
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
                                    order.mechanic_urgency_feedback === level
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
                  <InputFormControl
                    control={editControl}
                    name='currentMileage'
                    label='Quilometragem atual'
                    type='number'
                  />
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

            {/* ===== ABA: ITENS ===== */}
            <RadixTabs.Content value='itens'>
              <div className='mt-4'>
                <div className='flex items-center justify-between'>
                  <h3 className='text-[13px] font-bold'>Itens</h3>

                  {!isAddItemFormOpen && (
                    <button
                      type='button'
                      onClick={() => setIsAddItemFormOpen(true)}
                      className='inline-flex items-center gap-1 text-[12.5px] font-semibold text-clay hover:underline'
                    >
                      <Plus size={13} />
                      Adicionar item
                    </button>
                  )}
                </div>

                {order.items.length === 0 ? (
                  <p className='mt-1.5 text-[12.5px] text-text-muted'>
                    Nenhum item adicionado ainda.
                  </p>
                ) : (
                  <div className='mt-2 flex flex-col gap-1.5'>
                    {order.items.map((item) => (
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
                        {formatCurrencyBRL(order.total_amount)}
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
                      <Button
                        type='submit'
                        variant='ghost'
                        disabled={isAddingItem}
                      >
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

            {/* ===== ABA: PAGAMENTOS ===== */}
            <RadixTabs.Content value='pagamentos'>
              <div className='mt-4'>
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
                              {payment.status === 'PAID'
                                ? 'Estornar'
                                : 'Cancelar'}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {canManagePayments &&
                  (order.status === 'CANCELED' ? (
                    <p className='mt-3 text-[12px] text-text-muted'>
                      OS cancelada — não é possível registrar novos pagamentos.
                    </p>
                  ) : (
                    <form
                      onSubmit={handleRegisterPaymentSubmit(
                        handleRegisterPayment
                      )}
                      noValidate
                      className='mt-3 rounded-[9px] border border-border bg-surface-2 p-3'
                    >
                      <InputFormControl
                        control={paymentControl}
                        name='amount'
                        label='Valor'
                        type='number'
                        placeholder='0,00'
                      />

                      <SelectPickerFormControl
                        control={paymentControl}
                        name='paymentMethod'
                        label='Forma de pagamento'
                        placeholder='Selecione'
                        data={PAYMENT_METHOD_OPTIONS}
                      />

                      <div className='mt-4'>
                        <Button
                          type='submit'
                          variant='ghost'
                          disabled={isRegisteringPayment}
                        >
                          {isRegisteringPayment
                            ? 'Registrando...'
                            : 'Registrar pagamento'}
                        </Button>
                      </div>
                    </form>
                  ))}
              </div>
            </RadixTabs.Content>

            {/* ===== ABA: FOTOS ===== */}
            <RadixTabs.Content value='fotos'>
              <div className='mt-4'>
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
                      <Button
                        type='submit'
                        variant='ghost'
                        disabled={isUploadingPhoto}
                      >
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
    </>
  );
}
