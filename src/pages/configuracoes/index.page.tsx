import { zodResolver } from '@hookform/resolvers/zod';
import { format } from '@formkit/tempo';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import {
  FloppyDisk,
  Image as ImageIcon,
  MagnifyingGlass,
  Sparkle,
  Trash,
} from 'phosphor-react';
import { ChangeEvent, useCallback, useEffect, useState } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { AlertDialog } from '@/components/Form/AlertDialog';
import { Button } from '@/components/Form/Button';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { InputMaskFormControl } from '@/components/Form/InputMaskFormControl';
import { useWorkshop } from '@/hooks/workshop';
import { api } from '@/lib/apiClient';
import { usePermissions } from '@/utils/permissions';
import { validateCNPJ } from '@/utils/validateCNPJ';
import { withSSRAuth } from '@/utils/withSSRAuth';

// ============ VIACEP (mesmo padrão do Signup) ============
interface IAddressViaCep {
  logradouro: string;
  bairro: string;
  uf: string;
  localidade: string;
  erro?: boolean;
}

// ============ UPLOAD DA LOGO ============
// Mesma validação client-side já usada pro upload de fotos de checklist
// (ver ordens-de-servico/index.page.tsx) — tipo/tamanho aceitos pela API
// (ver config/upload.ts), checados antes de alcançar o 400 dela.
const ALLOWED_LOGO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_LOGO_SIZE_BYTES = 5 * 1024 * 1024;

// ============ SCHEMA: DADOS DA OFICINA ============
const optionalEmail = zod
  .union([zod.literal(''), zod.string().trim().email('E-mail inválido')])
  .optional();

const workshopFormSchema = zod.object({
  name: zod.string().trim().min(1, 'Informe o nome da oficina'),
  // Só entra no formulário/payload quando a oficina ainda não tem CNPJ —
  // ver bloco condicional no JSX e a mutation abaixo. Mesma validação do
  // Signup (`validateCNPJ`, opcional) — ver `utils/validateCNPJ.ts`.
  cnpj: zod
    .string()
    .trim()
    .refine((value) => !value || validateCNPJ(value), {
      message: 'CNPJ inválido',
    })
    .optional(),
  // Telefone e endereço (exceto complemento) obrigatórios desde
  // 2026-12-09 (decisão confirmada com o usuário, ver CLAUDE.md) — a API
  // já exige isso em PUT /workshops, valendo também pra oficinas
  // cadastradas antes dessa mudança (ao salvar de novo aqui, precisam
  // preencher). Mesma regra do Signup.
  phone: zod.string().trim().min(1, 'Informe o telefone'),
  email: optionalEmail,
  addressStreet: zod.string().trim().min(1, 'Informe a rua'),
  addressNumber: zod.string().trim().min(1, 'Informe o número'),
  addressComplement: zod.string().trim().optional(),
  addressNeighborhood: zod.string().trim().min(1, 'Informe o bairro'),
  addressCity: zod.string().trim().min(1, 'Informe a cidade'),
  addressState: zod.string().trim().length(2, 'Informe a UF'),
  addressZipCode: zod.string().trim().min(1, 'Informe o CEP'),
});

type IWorkshopFormData = zod.infer<typeof workshopFormSchema>;

export default function ConfiguracoesPage() {
  const queryClient = useQueryClient();
  const { data: workshop } = useWorkshop();
  const { canEditWorkshop } = usePermissions();

  const isPro = workshop?.subscription.plan === 'PRO';
  // Cancelamento em andamento (Pro até grace_period_ends_at, mas já
  // pedido) — distinto de "nunca assinou" (canceled_at null).
  const hasPendingCancellation = Boolean(workshop?.subscription.canceled_at);
  // "Já paga o Básico de verdade" (passou do trial, tem renews_at) vs.
  // "ainda no teste grátis" (renews_at null) — muda qual botão mostrar.
  const isPayingBasic = !isPro && Boolean(workshop?.subscription.renews_at);

  const [isLoadingSearchAddressByZipCode, setIsLoadingSearchAddressByZipCode] =
    useState(false);

  // ============ FORM: DADOS DA OFICINA ============
  const { control, handleSubmit, reset, watch, setValue } =
    useForm<IWorkshopFormData>({
      resolver: zodResolver(workshopFormSchema),
      // Preenchido via reset() assim que o workshop carrega (ver useEffect
      // mais abaixo) — useForm não espera a query, então nasce vazio.
      defaultValues: {
        name: '',
        cnpj: '',
        phone: '',
        email: '',
        addressStreet: '',
        addressNumber: '',
        addressComplement: '',
        addressNeighborhood: '',
        addressCity: '',
        addressState: '',
        addressZipCode: '',
      },
    });

  const addressZipCodeField = watch('addressZipCode');

  // Preenche o formulário assim que os dados reais da oficina chegam (ou
  // mudam, ex: depois de salvar) — reset() troca os valores E limpa o
  // estado "dirty"/erros, diferente de setValue campo a campo. Em efeito
  // (não direto no corpo do componente) — mutar estado/ref durante o
  // render é um padrão frágil, evitado de propósito aqui.
  useEffect(() => {
    if (!workshop) {
      return;
    }

    reset({
      name: workshop.name,
      cnpj: workshop.cnpj ?? '',
      phone: workshop.phone ?? '',
      email: workshop.email ?? '',
      addressStreet: workshop.address.street ?? '',
      addressNumber: workshop.address.number ?? '',
      addressComplement: workshop.address.complement ?? '',
      addressNeighborhood: workshop.address.neighborhood ?? '',
      addressCity: workshop.address.city ?? '',
      addressState: workshop.address.state ?? '',
      addressZipCode: workshop.address.zip_code ?? '',
    });
  }, [workshop, reset]);

  // MUTATION UPDATE WORKSHOP
  const { mutateAsync: updateWorkshopMutate, isPending: isLoadingUpdate } =
    useMutation({
      mutationFn: async ({
        name,
        cnpj,
        phone,
        email,
        addressStreet,
        addressNumber,
        addressComplement,
        addressNeighborhood,
        addressCity,
        addressState,
        addressZipCode,
      }: IWorkshopFormData) => {
        if (!workshop) {
          return;
        }

        await api.put('/workshops', {
          id: workshop.id,
          name,
          // `cnpj` tem regra própria na API (ver openapi.yaml,
          // `PUT /workshops`): omitir a chave preserva o valor atual;
          // `ADMIN` só pode PREENCHER um CNPJ ainda vazio, nunca mudar
          // ou limpar um já salvo (403). Por isso só manda a chave
          // quando a oficina ainda não tinha CNPJ nenhum — se já tinha,
          // o campo fica `disabled` no formulário (ver JSX), então
          // `cnpj` aqui sempre seria o mesmo valor de qualquer forma;
          // omitir em vez de reenviar evita depender de como a API trata
          // um valor "igual ao que já está salvo".
          ...(!workshop.cnpj && cnpj ? { cnpj } : {}),
          phone: phone || null,
          email: email || null,
          addressStreet: addressStreet || null,
          addressNumber: addressNumber || null,
          addressComplement: addressComplement || null,
          addressNeighborhood: addressNeighborhood || null,
          addressCity: addressCity || null,
          addressState: addressState || null,
          addressZipCode: addressZipCode || null,
        });
      },
      onSuccess: () => {
        toast.success('Dados da oficina atualizados.', {
          position: 'bottom-center',
          autoClose: 4000,
        });

        // Re-busca GET /workshops/me — reflete o que foi salvo de verdade
        // (inclusive na tenant box da sidebar, que usa o mesmo useWorkshop).
        queryClient.invalidateQueries({ queryKey: ['workshop', 'me'] });
      },
      onError: (error) => {
        // Mesmo padrão já usado pro CNPJ duplicado no Signup — nunca
        // mostrar a mensagem crua da API (vem em inglês), sempre uma
        // em PT-BR própria (ver CLAUDE.md, "Como trabalhar").
        const message =
          axios.isAxiosError(error) && error.response?.status === 400
            ? 'Esse CNPJ já está cadastrado em outra oficina.'
            : 'Não foi possível salvar os dados da oficina.';

        toast.error(message, {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });
  // END MUTATION UPDATE WORKSHOP

  const handleUpdateWorkshop: SubmitHandler<IWorkshopFormData> = useCallback(
    async (formData) => {
      // `try/catch` faltava aqui antes (bug real, pré-existente a esta
      // sessão) — sem ele, o `mutateAsync` relança o erro depois de
      // chamar o `onError` da mutation, e sem nada pra pegar essa
      // rejeição, o Next.js mostrava a tela de erro de runtime por cima
      // do toast (que já disparava certo). Só apareceu agora porque o
      // CNPJ duplicado é o primeiro erro de verdade que esse formulário
      // passou a ter como alcançar na prática. Mesmo padrão usado em
      // todas as outras mutations do projeto (ver clientes-veiculos,
      // produtos).
      try {
        await updateWorkshopMutate(formData);
      } catch {
        // erro já tratado no onError da mutation acima.
      }
    },
    [updateWorkshopMutate]
  );

  // ============ UPLOAD/REMOÇÃO DA LOGO ============
  // Endpoint dedicado (POST/DELETE /workshops/:id/logo) em vez de mandar a
  // logo dentro do PUT /workshops de cima — decisão confirmada com o
  // usuário: assim não precisa reenviar telefone/endereço só pra trocar a
  // logo, e nunca corre risco de apagar a logo sem querer num PUT que nem
  // pretendia falar dela. Mesmo padrão de upload de arquivo já usado pras
  // fotos de checklist (ver ordens-de-servico/index.page.tsx): arquivo como
  // `useState<File|null>` fora do RHF, reset trocando a `key` do input.
  const [selectedLogoFile, setSelectedLogoFile] = useState<File | null>(null);
  const [logoFileInputKey, setLogoFileInputKey] = useState(0);

  function handleSelectLogoFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;

    if (file && !ALLOWED_LOGO_MIME_TYPES.includes(file.type)) {
      toast.error(
        'Tipo de arquivo não aceito. Envie uma imagem JPEG, PNG ou WEBP.',
        { position: 'bottom-center', autoClose: 5000 }
      );
      setSelectedLogoFile(null);
      setLogoFileInputKey((key) => key + 1);
      return;
    }

    if (file && file.size > MAX_LOGO_SIZE_BYTES) {
      toast.error('Arquivo maior que 5MB.', {
        position: 'bottom-center',
        autoClose: 5000,
      });
      setSelectedLogoFile(null);
      setLogoFileInputKey((key) => key + 1);
      return;
    }

    setSelectedLogoFile(file);
  }

  const { mutateAsync: uploadLogoMutate, isPending: isUploadingLogo } =
    useMutation({
      mutationFn: async () => {
        if (!workshop || !selectedLogoFile) {
          return;
        }

        const payload = new FormData();
        payload.append('logo', selectedLogoFile);

        await api.post(`/workshops/${workshop.id}/logo`, payload, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      },
      onSuccess: () => {
        toast.success('Logo atualizada.', {
          position: 'bottom-center',
          autoClose: 4000,
        });
        queryClient.invalidateQueries({ queryKey: ['workshop', 'me'] });
      },
      onError: (error) => {
        // Os dois 400 alcançáveis por aqui (tipo/tamanho inválido) já são
        // bloqueados na validação do próprio input — este fallback é só
        // pra algo inesperado passar por eles mesmo assim (ex.: arquivo
        // corrompido). Mensagem própria em vez da mensagem crua da API.
        const message =
          axios.isAxiosError(error) && error.response?.status === 400
            ? 'Não foi possível enviar a logo — confira o tipo (JPEG/PNG/WEBP) e o tamanho (até 5MB).'
            : 'Não foi possível enviar a logo.';

        toast.error(message, { position: 'bottom-center', autoClose: 5000 });
      },
    });

  const handleUploadLogo = useCallback(async () => {
    if (!selectedLogoFile) {
      toast.error('Selecione uma imagem.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
      return;
    }

    try {
      await uploadLogoMutate();
      setSelectedLogoFile(null);
      setLogoFileInputKey((key) => key + 1);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  }, [selectedLogoFile, uploadLogoMutate]);

  // Remover PEDE confirmação — mesma convenção de qualquer ação
  // destrutiva do projeto (excluir cliente, cancelar OS, apagar foto de
  // checklist).
  const [isRemoveLogoConfirmOpen, setIsRemoveLogoConfirmOpen] = useState(false);

  const { mutate: removeLogoMutate, isPending: isRemovingLogo } = useMutation({
    mutationFn: async () => {
      if (!workshop) {
        return;
      }

      await api.delete(`/workshops/${workshop.id}/logo`);
    },
    onSuccess: () => {
      toast.success('Logo removida.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
      queryClient.invalidateQueries({ queryKey: ['workshop', 'me'] });
      setIsRemoveLogoConfirmOpen(false);
    },
    onError: () => {
      toast.error('Não foi possível remover a logo.', {
        position: 'bottom-center',
        autoClose: 5000,
      });
    },
  });
  // ============ FIM UPLOAD/REMOÇÃO DA LOGO ============

  // Busca endereço via ViaCEP — mesmo código do Signup (ver comentário lá).
  const handleSearchAddressByZipCode = useCallback(async () => {
    if (!addressZipCodeField) {
      toast.error('Informe um CEP pra buscar.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
      return;
    }

    try {
      setIsLoadingSearchAddressByZipCode(true);

      const response = await axios.get(
        `https://viacep.com.br/ws/${addressZipCodeField}/json/`
      );

      const { logradouro, bairro, localidade, uf, erro } =
        response.data as IAddressViaCep;

      if (erro) {
        toast.error('CEP não encontrado.', {
          position: 'bottom-center',
          autoClose: 4000,
        });
        return;
      }

      setValue('addressStreet', logradouro);
      setValue('addressNeighborhood', bairro);
      setValue('addressCity', localidade);
      setValue('addressState', uf);
    } catch {
      toast.error('CEP inválido.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
    } finally {
      setIsLoadingSearchAddressByZipCode(false);
    }
  }, [addressZipCodeField, setValue]);

  // ============ PLANO E ASSINATURA ============
  const { mutateAsync: upgradeToProMutate, isPending: isLoadingUpgrade } =
    useMutation({
      mutationFn: async () => {
        const response = await api.post('/workshops/upgrade-to-pro');

        return response.data.checkout_url as string;
      },
      onError: () => {
        toast.error('Não foi possível iniciar o upgrade pro Pro agora.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });

  const { mutateAsync: subscribeToBasicMutate, isPending: isLoadingSubscribe } =
    useMutation({
      mutationFn: async () => {
        const response = await api.post('/workshops/subscribe-to-basic');

        return response.data.checkout_url as string;
      },
      onError: () => {
        toast.error('Não foi possível iniciar a assinatura do Básico agora.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });

  const { mutateAsync: cancelSubscriptionMutate, isPending: isLoadingCancel } =
    useMutation({
      mutationFn: async () => {
        const response = await api.post('/workshops/cancel-subscription');

        return response.data.pro_until as string;
      },
      onSuccess: (proUntil) => {
        const formattedDate = format(new Date(proUntil), 'DD/MM/YYYY', 'pt-BR');

        toast.success(
          `Cancelamento registrado — você continua Pro até ${formattedDate}.`,
          { position: 'bottom-center', autoClose: 6000 }
        );

        queryClient.invalidateQueries({ queryKey: ['workshop', 'me'] });
      },
      onError: () => {
        toast.error('Não foi possível cancelar a assinatura agora.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });

  const handleUpgradeToPro = useCallback(async () => {
    try {
      const checkoutUrl = await upgradeToProMutate();

      toast.info('Redirecionando pra página de pagamento da AbacatePay...', {
        position: 'bottom-center',
        autoClose: 3000,
      });

      window.location.href = checkoutUrl;
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  }, [upgradeToProMutate]);

  const handleSubscribeToBasic = useCallback(async () => {
    try {
      const checkoutUrl = await subscribeToBasicMutate();

      toast.info('Redirecionando pra página de pagamento da AbacatePay...', {
        position: 'bottom-center',
        autoClose: 3000,
      });

      window.location.href = checkoutUrl;
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  }, [subscribeToBasicMutate]);

  const handleCancelSubscription = useCallback(async () => {
    try {
      await cancelSubscriptionMutate();
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  }, [cancelSubscriptionMutate]);

  return (
    <AppShell title='Configurações' subtitle='Dados da oficina e plano'>
      {/* Edição de dados da oficina e gestão de assinatura são ação de
          ADMIN só (PUT /workshops e as 3 rotas de autogestão da
          assinatura bloqueiam RECEPTIONIST/MECHANIC com 403, confirmado
          lendo api-argila-auto) — as 2 seções somem pra quem não é ADMIN,
          em vez de mostrar um formulário que ia dar erro ao salvar. */}
      {canEditWorkshop && (
        <>
          {/* ===== SEÇÃO 1: DADOS DA OFICINA ===== */}
          <section className='rounded-[10px] border border-border bg-surface p-6'>
            <h2 className='font-display text-lg font-bold'>Dados da oficina</h2>
            <p className='mt-1 text-[13px] text-text-muted'>
              {workshop?.cnpj
                ? 'CNPJ não pode ser alterado depois de preenchido.'
                : 'CNPJ ainda não informado — pode ser preenchido agora, mas não poderá ser alterado depois.'}
            </p>

            <form
              onSubmit={handleSubmit(handleUpdateWorkshop)}
              noValidate
              className='mt-5 max-w-2xl'
            >
              <InputFormControl
                control={control}
                name='name'
                label='Nome da oficina'
                placeholder='Ex: Oficina do João'
              />

              {/* Campo âncora com regra "preenche uma vez, nunca mais muda"
              (ver openapi.yaml, PUT /workshops) — diferente de
              sku/document/plate (sempre disabled, não dá nem pra
              preencher depois), aqui o campo nasce editável enquanto a
              oficina não tem CNPJ nenhum, e vira `disabled` assim que
              um valor é salvo. Mesma máscara do Signup
              (InputMaskFormControl, unmask padrão → só dígitos). */}
              {workshop?.cnpj ? (
                <div className='mt-4'>
                  <label
                    htmlFor='workshop-cnpj'
                    className='mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'
                  >
                    CNPJ
                  </label>
                  <input
                    id='workshop-cnpj'
                    value={workshop.cnpj}
                    disabled
                    className='w-full rounded-[9px] border border-border-strong bg-surface-2 px-3.5 py-2.5 text-sm text-text-muted outline-none'
                  />
                </div>
              ) : (
                <InputMaskFormControl
                  control={control}
                  name='cnpj'
                  label='CNPJ (opcional)'
                  mask='00.000.000/0000-00'
                  placeholder='00.000.000/0001-00'
                />
              )}

              <div className='flex gap-3'>
                <div className='flex-1'>
                  <InputMaskFormControl
                    control={control}
                    name='phone'
                    label='Telefone'
                    mask='(00) 00000-0000'
                    placeholder='(11) 99999-9999'
                  />
                </div>
                <div className='flex-1'>
                  <InputFormControl
                    control={control}
                    name='email'
                    label='E-mail'
                    type='email'
                    placeholder='contato@suaoficina.com.br'
                  />
                </div>
              </div>

              {/* Upload de verdade (multipart) em vez do antigo campo de
              texto "URL da logo" — endpoint próprio (POST/DELETE
              /workshops/:id/logo, fora deste form), ver mutations
              uploadLogoMutate/removeLogoMutate acima. Preview em
              miniatura quando a oficina já tem logo salva — decisão
              confirmada com o usuário. */}
              <div className='mt-4'>
                <p className='mb-1.5 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                  Logo da oficina
                </p>

                {workshop?.logo_url && (
                  <div className='mb-3 flex items-center gap-3'>
                    {/* <img> simples, não next/image — mesma pegadinha de
                    hydration mismatch já documentada no CLAUDE.md. */}
                    <img
                      src={`${process.env.NEXT_PUBLIC_API_URL}${workshop.logo_url}`}
                      alt='Logo atual da oficina'
                      className='h-16 w-16 rounded-[9px] border border-border object-contain bg-surface-2 p-1.5'
                    />
                    <Button
                      type='button'
                      onClick={() => setIsRemoveLogoConfirmOpen(true)}
                      className='w-auto! bg-crit px-3 py-2 text-[12.5px] hover:opacity-90'
                    >
                      <span className='inline-flex items-center gap-1.5'>
                        <Trash size={15} />
                        Remover logo
                      </span>
                    </Button>
                  </div>
                )}

                <div className='flex flex-wrap items-center gap-3'>
                  <input
                    id='workshop-logo-file'
                    key={logoFileInputKey}
                    type='file'
                    accept='image/jpeg,image/png,image/webp'
                    onChange={handleSelectLogoFile}
                    className='block text-[12.5px] text-text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-clay file:px-3 file:py-1.5 file:text-[12.5px] file:font-bold file:text-white'
                  />
                  <Button
                    type='button'
                    onClick={handleUploadLogo}
                    disabled={isUploadingLogo || !selectedLogoFile}
                    className='w-auto! px-4 py-2 text-[12.5px]'
                  >
                    <span className='inline-flex items-center gap-1.5'>
                      <ImageIcon size={15} />
                      {isUploadingLogo
                        ? 'Enviando...'
                        : workshop?.logo_url
                          ? 'Trocar logo'
                          : 'Enviar logo'}
                    </span>
                  </Button>
                </div>
                <p className='mt-1.5 text-[11.5px] text-text-muted'>
                  JPEG, PNG ou WEBP, até 5MB.
                </p>
              </div>

              <p className='mt-6 mb-1 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                Endereço
              </p>
              <div className='flex items-end gap-3'>
                <div className='flex-1'>
                  <InputMaskFormControl
                    control={control}
                    name='addressZipCode'
                    label='CEP'
                    mask='00000-000'
                    unmask={false}
                    placeholder='00000-000'
                  />
                </div>
                {/* Sem margem extra no botão — ver signup/index.page.tsx
                    pra explicação completa do bug de alinhamento que o
                    `div.mb-4` causava aqui (corrigido 03/12/2026). */}
                <Button
                  type='button'
                  onClick={handleSearchAddressByZipCode}
                  disabled={isLoadingSearchAddressByZipCode}
                  className='w-auto! px-4'
                >
                  <MagnifyingGlass size={18} />
                </Button>
              </div>
              <div className='flex gap-3'>
                <div className='flex-3'>
                  <InputFormControl
                    control={control}
                    name='addressStreet'
                    label='Rua'
                    placeholder='Preenchido pelo CEP'
                    disabled
                  />
                </div>
                <div className='flex-1'>
                  <InputFormControl
                    control={control}
                    name='addressNumber'
                    label='Número'
                    placeholder='123'
                  />
                </div>
              </div>
              <InputFormControl
                control={control}
                name='addressComplement'
                label='Complemento (opcional)'
                placeholder='Sala, bloco, etc.'
              />
              <div className='flex gap-3'>
                <div className='flex-1'>
                  <InputFormControl
                    control={control}
                    name='addressNeighborhood'
                    label='Bairro'
                    placeholder='Preenchido pelo CEP'
                    disabled
                  />
                </div>
                <div className='flex-1'>
                  <InputFormControl
                    control={control}
                    name='addressCity'
                    label='Cidade'
                    placeholder='Preenchido pelo CEP'
                    disabled
                  />
                </div>
              </div>
              <div className='w-20'>
                <InputFormControl
                  control={control}
                  name='addressState'
                  label='UF'
                  placeholder='UF'
                  disabled
                />
              </div>

              <div className='mt-5 max-w-xs'>
                <Button type='submit' disabled={isLoadingUpdate || !workshop}>
                  <span className='inline-flex items-center justify-center gap-2'>
                    <FloppyDisk size={18} />
                    {isLoadingUpdate ? 'Salvando...' : 'Salvar dados'}
                  </span>
                </Button>
              </div>
            </form>
          </section>

          {/* ===== SEÇÃO 2: PLANO E ASSINATURA ===== */}
          <section className='mt-6 rounded-[10px] border border-border bg-surface p-6'>
            <h2 className='font-display text-lg font-bold'>
              Plano e assinatura
            </h2>

            {!workshop ? (
              <p className='mt-2 text-[13px] text-text-muted'>Carregando...</p>
            ) : (
              <div className='mt-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between'>
                <div>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-extrabold uppercase tracking-wide ${
                      isPro
                        ? 'bg-clay-soft text-clay-deep'
                        : 'bg-steel-soft text-steel'
                    }`}
                  >
                    {isPro && <Sparkle size={13} weight='fill' />}
                    {isPro ? 'Pro' : 'Básico'}
                  </span>

                  {/* Mensagem de status muda conforme o estado real da
                  assinatura (ver workshop.subscription no openapi.yaml):
                  Pro com cancelamento pendente, Pro ativo, Básico pago,
                  ou ainda em teste grátis. */}
                  <p className='mt-2 text-[13px] text-text-muted'>
                    {isPro && hasPendingCancellation && (
                      <>
                        Cancelamento em andamento — continua Pro até{' '}
                        {format(
                          new Date(workshop.subscription.grace_period_ends_at!),
                          'DD/MM/YYYY',
                          'pt-BR'
                        )}
                        .
                      </>
                    )}
                    {isPro &&
                      !hasPendingCancellation &&
                      workshop.subscription.renews_at && (
                        <>
                          Renova em{' '}
                          {format(
                            new Date(workshop.subscription.renews_at),
                            'DD/MM/YYYY',
                            'pt-BR'
                          )}
                          .
                        </>
                      )}
                    {!isPro &&
                      isPayingBasic &&
                      workshop.subscription.renews_at && (
                        <>
                          Renova em{' '}
                          {format(
                            new Date(workshop.subscription.renews_at),
                            'DD/MM/YYYY',
                            'pt-BR'
                          )}
                          .
                        </>
                      )}
                    {!isPro && !isPayingBasic && (
                      <>
                        Teste grátis até{' '}
                        {format(
                          new Date(workshop.subscription.trial_ends_at),
                          'DD/MM/YYYY',
                          'pt-BR'
                        )}
                        {workshop.subscription.blocked && ' — acesso bloqueado'}
                        .
                      </>
                    )}
                  </p>
                </div>

                <div className='flex flex-wrap gap-3'>
                  {!isPro && (
                    <div className='w-44'>
                      <Button
                        variant='ghost'
                        onClick={handleSubscribeToBasic}
                        disabled={isLoadingSubscribe || isPayingBasic}
                      >
                        {isLoadingSubscribe ? 'Abrindo...' : 'Assinar Básico'}
                      </Button>
                    </div>
                  )}

                  {!isPro && (
                    <div className='w-44'>
                      <Button
                        onClick={handleUpgradeToPro}
                        disabled={isLoadingUpgrade}
                      >
                        <span className='inline-flex items-center justify-center gap-2'>
                          <Sparkle size={16} />
                          {isLoadingUpgrade ? 'Abrindo...' : 'Virar Pro'}
                        </span>
                      </Button>
                    </div>
                  )}

                  {isPro && !hasPendingCancellation && (
                    <div className='w-48'>
                      <Button
                        variant='ghost'
                        onClick={handleCancelSubscription}
                        disabled={isLoadingCancel}
                      >
                        {isLoadingCancel
                          ? 'Cancelando...'
                          : 'Cancelar assinatura'}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {!canEditWorkshop && (
        <div className='rounded-[10px] border border-border bg-surface p-10 text-center shadow-[0_1px_2px_rgba(43,36,32,0.06),0_8px_24px_-12px_rgba(43,36,32,0.14)]'>
          <h3 className='font-display text-lg font-bold'>
            Sem acesso a esta página
          </h3>
          <p className='mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-text-muted'>
            Configurações da oficina são restritas a administradores e recepção.
          </p>
        </div>
      )}

      <AlertDialog
        open={isRemoveLogoConfirmOpen}
        onOpenChange={setIsRemoveLogoConfirmOpen}
        title='Remover a logo da oficina?'
        description='A logo atual será apagada. Você pode enviar outra depois, a qualquer momento.'
        confirmLabel='Remover logo'
        confirmLoadingLabel='Removendo...'
        cancelLabel='Voltar'
        tone='destructive'
        isLoading={isRemovingLogo}
        onConfirm={() => removeLogoMutate()}
      />
    </AppShell>
  );
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    props: {},
  };
});
