import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import Head from 'next/head';
import { MagnifyingGlass, Pencil, Plus, Trash, UserPlus } from 'phosphor-react';
import { useCallback, useEffect, useState } from 'react';
import { SubmitHandler, useForm } from 'react-hook-form';
import { toast } from 'react-toastify';
import { z as zod } from 'zod';

import { AppShell } from '@/components/AppShell';
import { Dialog } from '@/components/Dialog';
import { AlertDialog } from '@/components/Form/AlertDialog';
import { Button, buttonClassName } from '@/components/Form/Button';
import { InputFormControl } from '@/components/Form/InputFormControl';
import { InputMaskFormControl } from '@/components/Form/InputMaskFormControl';
import { SelectPickerFormControl } from '@/components/Form/SelectPickerFormControl';
import { Switch } from '@/components/Form/Switch';
import { Pagination } from '@/components/Pagination';
import { ICustomer, ICustomerVehicle, useCustomers } from '@/hooks/customers';
import { api } from '@/lib/apiClient';
import { usePermissions } from '@/utils/permissions';
import { validateDocument } from '@/utils/validateDocument';
import { withSSRAuth } from '@/utils/withSSRAuth';

// ============ VIACEP (mesmo padrão do Signup/Configurações) ============
interface IAddressViaCep {
  logradouro: string;
  bairro: string;
  uf: string;
  localidade: string;
  erro?: boolean;
}

// ============ SCHEMA: CADASTRO COMBINADO (cliente + 1º veículo) ============
// Decisão confirmada com o usuário: o 1º cadastro do cliente já inclui o
// 1º veículo dele num formulário só (como o Signup faz com oficina+
// endereço); veículos adicionais entram depois pelo "+ Adicionar
// veículo" de cada linha. Document aceita CPF OU CNPJ (ver
// validateDocument.ts) — o InputMaskFormControl usa uma máscara
// dinâmica (ver componente) que já entrega só os dígitos.
const optionalEmail = zod
  .union([zod.literal(''), zod.string().trim().email('E-mail inválido')])
  .optional();

// Ano do veículo: obrigatório, dropdown fechado (SelectPickerFormControl)
// em vez de número livre — decisão confirmada com o usuário em 02/12/2026,
// depois de observar em teste que o campo antigo (number livre, opcional)
// aceitava valores como -1. O dropdown já impede qualquer valor fora da
// lista (negativo, zero, ano absurdo), então o schema só precisa garantir
// que algo foi selecionado. Valor do SelectPicker é sempre string — ver
// VEHICLE_YEAR_OPTIONS/CURRENT_YEAR mais abaixo.
const requiredYear = zod.string().trim().min(1, 'Selecione o ano');

// Lista de opções do dropdown de ano — do ano atual + 1 (cobre veículo
// 0km do ano seguinte, caso comum no fim do ano) até 1950, do mais recente
// pro mais antigo (faixa e ordem confirmadas com o usuário em 02/12/2026).
const CURRENT_YEAR = new Date().getFullYear();
const VEHICLE_YEAR_OPTIONS = Array.from(
  { length: CURRENT_YEAR + 1 - 1950 + 1 },
  (_, index) => {
    const year = CURRENT_YEAR + 1 - index;
    return { label: String(year), value: String(year) };
  }
);

// Quilometragem do veículo: obrigatória de verdade — `zod.coerce.number()`
// sozinho transformaria um campo vazio ('') em 0 (Number('') === 0 em JS),
// então sem o preprocess abaixo a pessoa podia deixar o campo em branco e
// a validação nunca pegava (mesmo cuidado do `requiredCoercedNumber` já
// usado em ordens-de-servico/produtos).
function requiredMileage() {
  return zod.preprocess(
    (value) => (value === '' ? undefined : value),
    zod.coerce
      .number({
        invalid_type_error: 'Informe a quilometragem',
        required_error: 'Informe a quilometragem',
      })
      .min(0, 'Quilometragem não pode ser negativa')
  );
}

// Decisão confirmada com o usuário em 02/12/2026: quilometragem 0 só faz
// sentido pra um veículo 0km (ano atual ou o seguinte, já que o dropdown
// de ano permite escolher o do próximo ano pra cobrir esse caso) — pra
// qualquer ano anterior, 0 km é quase sempre erro de digitação, então
// passa a ser bloqueado.
function isBrandNewVehicleYear(year: string): boolean {
  return year === String(CURRENT_YEAR) || year === String(CURRENT_YEAR + 1);
}

function validateMileageAgainstYear<
  TData extends { year: string; mileage: number },
>(data: TData, ctx: zod.RefinementCtx, mileagePath: string) {
  if (!isBrandNewVehicleYear(data.year) && data.mileage === 0) {
    ctx.addIssue({
      code: zod.ZodIssueCode.custom,
      path: [mileagePath],
      message: `Quilometragem não pode ser 0 pra um veículo de ${data.year} — só é aceito pra veículo 0km (${CURRENT_YEAR} ou ${CURRENT_YEAR + 1})`,
    });
  }
}

const createCustomerWithVehicleFormSchema = zod
  .object({
    // Cliente
    customerName: zod.string().trim().min(1, 'Informe o nome do cliente'),
    customerDocument: zod
      .string()
      .trim()
      .min(1, 'Informe o CPF ou CNPJ')
      .refine((value) => validateDocument(value), 'CPF ou CNPJ inválido'),
    customerPhone: zod.string().trim().min(1, 'Informe o telefone'),
    customerEmail: optionalEmail,
    // Endereço estruturado (mesmo padrão do form da oficina em
    // Configurações) — preenchido via busca por CEP (ViaCEP). Exceto
    // complemento, obrigatório desde 2026-12-09 (decisão confirmada com
    // o usuário, mesma regra já aplicada pra Workshop) — a API já exige
    // isso em POST /customers.
    customerAddressStreet: zod.string().trim().min(1, 'Informe a rua'),
    customerAddressNumber: zod.string().trim().min(1, 'Informe o número'),
    customerAddressComplement: zod.string().trim().optional(),
    customerAddressNeighborhood: zod.string().trim().min(1, 'Informe o bairro'),
    customerAddressCity: zod.string().trim().min(1, 'Informe a cidade'),
    customerAddressState: zod.string().trim().length(2, 'Informe a UF'),
    customerAddressZipCode: zod.string().trim().min(1, 'Informe o CEP'),

    // Veículo (1º do cliente)
    vehiclePlate: zod.string().trim().min(1, 'Informe a placa'),
    vehicleBrand: zod.string().trim().min(1, 'Informe a marca'),
    vehicleModel: zod.string().trim().min(1, 'Informe o modelo'),
    vehicleYear: requiredYear,
    vehicleColor: zod.string().trim().optional(),
    vehicleChassisNumber: zod.string().trim().optional(),
    vehicleCurrentMileage: requiredMileage(),
  })
  .superRefine((data, ctx) =>
    validateMileageAgainstYear(
      { year: data.vehicleYear, mileage: data.vehicleCurrentMileage },
      ctx,
      'vehicleCurrentMileage'
    )
  );

type ICreateCustomerWithVehicleFormData = zod.infer<
  typeof createCustomerWithVehicleFormSchema
>;

// Usado só pra diferenciar, no onError da mutation, se o cliente já
// tinha sido criado quando o veículo falhou — ver mutationFn abaixo.
class VehicleCreationFailedError extends Error {
  customerName: string;

  constructor(customerName: string) {
    super('vehicle-creation-failed');
    this.customerName = customerName;
  }
}
// ============ FIM SCHEMA: CADASTRO COMBINADO ============

// ============ SCHEMA: EDITAR CLIENTE ============
// Mesmas regras do bloco "Cliente" do cadastro combinado, exceto
// `document` — PUT /customers não aceita editar documento (campo
// âncora, mesma lógica de CNPJ da oficina em Configurações), por isso
// nem entra neste schema.
const editCustomerFormSchema = zod.object({
  name: zod.string().trim().min(1, 'Informe o nome do cliente'),
  phone: zod.string().trim().min(1, 'Informe o telefone'),
  email: optionalEmail,
  // Endereço (exceto complemento) obrigatório desde 2026-12-09 — mesma
  // regra do cadastro combinado acima.
  addressStreet: zod.string().trim().min(1, 'Informe a rua'),
  addressNumber: zod.string().trim().min(1, 'Informe o número'),
  addressComplement: zod.string().trim().optional(),
  addressNeighborhood: zod.string().trim().min(1, 'Informe o bairro'),
  addressCity: zod.string().trim().min(1, 'Informe a cidade'),
  addressState: zod.string().trim().length(2, 'Informe a UF'),
  addressZipCode: zod.string().trim().min(1, 'Informe o CEP'),
});

type IEditCustomerFormData = zod.infer<typeof editCustomerFormSchema>;
// ============ FIM SCHEMA: EDITAR CLIENTE ============

// ============ SCHEMA: ADICIONAR/EDITAR VEÍCULO ============
// Um schema só pra adicionar um veículo novo a um cliente já existente
// E pra editar um veículo já cadastrado — os campos são os mesmos (o
// que muda é só o `customerId`, que no cadastro vem do cliente da linha
// clicada, e na edição vem do próprio veículo sendo editado, ver
// `vehicleModal` no componente). `plate` continua no schema nos dois
// modos (precisa mostrar o valor), mas só entra de verdade no corpo da
// requisição no modo de cadastro — PUT /vehicles não aceita editar
// placa (campo âncora).
const vehicleFormSchema = zod
  .object({
    plate: zod.string().trim().min(1, 'Informe a placa'),
    brand: zod.string().trim().min(1, 'Informe a marca'),
    model: zod.string().trim().min(1, 'Informe o modelo'),
    year: requiredYear,
    color: zod.string().trim().optional(),
    chassisNumber: zod.string().trim().optional(),
    currentMileage: requiredMileage(),
  })
  .superRefine((data, ctx) =>
    validateMileageAgainstYear(
      { year: data.year, mileage: data.currentMileage },
      ctx,
      'currentMileage'
    )
  );

type IVehicleFormData = zod.infer<typeof vehicleFormSchema>;

// `null` = modal fechado. 'create' = adicionando um veículo novo a um
// cliente que já existe (customerId/customerName vêm da linha
// clicada). 'edit' = editando um veículo já cadastrado — guarda o
// veículo INTEIRO (não só o id): desde que a API passou a embutir o
// Vehicle completo em Customer.vehicles (incl. color/chassisNumber), a
// linha clicada já tem tudo que o form precisa, sem chamada extra
// nenhuma.
type IVehicleModalState =
  | { mode: 'create'; customerId: string; customerName: string }
  | { mode: 'edit'; vehicle: ICustomerVehicle; customerName: string };
// ============ FIM SCHEMA: ADICIONAR/EDITAR VEÍCULO ============

// Mesmo valor usado como perPage em todos os outros `GET` paginados do
// admin (ver dashboard.ts, useRecentServiceOrders) — também é o default
// do próprio backend quando `perPage` não é informado (ver CLAUDE.md da
// API, "ACTIVE_PAGE_PER_PAGE_PARAM_DEFAULT").
const PER_PAGE = 10;

// Tempo de espera depois da última tecla digitada na busca antes de
// disparar a chamada à API — sem isso, cada letra digitada vira uma
// requisição nova. 400ms é o valor comum pra esse tipo de campo (rápido
// o suficiente pra parecer instantâneo, devagar o suficiente pra não
// sobrecarregar a API enquanto a pessoa ainda está digitando).
const SEARCH_DEBOUNCE_MS = 400;

// "12345678900" (11 dígitos, CPF) -> "123.456.789-00"
// "12345678000190" (14 dígitos, CNPJ) -> "12.345.678/0001-90"
// Documento vem sempre só-dígitos da API (ver validateDocument.ts/mask
// dinâmica no formulário, que manda unmasked pro backend) — formatação é
// só cosmética, pra exibição na tabela.
// `null` só acontece pra um cliente anonimizado (ver ICustomer.active em
// hooks/customers.ts) — na prática não aparece na listagem padrão, mas
// o tipo aceita pra não quebrar o cliente editado como somente-leitura.
function formatDocument(document: string | null): string {
  if (!document) {
    return '—';
  }

  const cleaned = document.replace(/[^\d]+/g, '');

  if (cleaned.length === 11) {
    return cleaned.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  }

  if (cleaned.length === 14) {
    return cleaned.replace(
      /(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/,
      '$1.$2.$3/$4-$5'
    );
  }

  // Documento com tamanho inesperado (não deveria acontecer, já que o
  // cadastro valida CPF/CNPJ antes de salvar) — mostra como veio, sem
  // quebrar a tela.
  return document;
}

// "(21) 98877-1234" a partir de "21988771234" — mesmo racional de
// formatDocument acima, cosmético pra exibição (o telefone já chega
// só-dígitos da API, igual ao document).
function formatPhone(phone: string | null): string {
  if (!phone) {
    return '—';
  }

  const cleaned = phone.replace(/[^\d]+/g, '');

  if (cleaned.length === 11) {
    return cleaned.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  }

  if (cleaned.length === 10) {
    return cleaned.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
  }

  return phone;
}

// Mostrado no lugar dos botões de editar/excluir quando o switch "Mostrar
// removidos" está ligado — decisão confirmada com o usuário em
// 24/11/2026: cliente removido já vem anonimizado da API (nome/documento/
// e-mail/telefone/endereço substituídos ou nulos, ver "Exclusão de
// cliente" no CLAUDE.md da API), e PUT /customers nem aceita `active` —
// não tem nenhuma ação possível aqui, só visualização.
function RemovedBadge() {
  return (
    <span className='inline-flex items-center rounded-full bg-neutral-soft px-2 py-0.5 text-[12px] font-semibold text-neutral-badge'>
      Removido
    </span>
  );
}

// ============ LISTA DE VEÍCULOS DO CLIENTE ============
// Compartilhado entre a tabela (telas largas) e os cards (telas
// estreitas, ver "CARDS (TELAS ESTREITAS)" mais abaixo) — mesmo bloco
// visual nos dois lugares, só muda o container em volta. Recebe
// callbacks em vez de mexer direto no estado da página (setVehicleModal
// etc.), pra não precisar virar parte do componente principal.
interface ICustomerVehiclesListProps {
  customer: ICustomer;
  canManageCustomers: boolean;
  onEditVehicle: (vehicle: ICustomerVehicle) => void;
  onAddVehicle: () => void;
}

function CustomerVehiclesList({
  customer,
  canManageCustomers,
  onEditVehicle,
  onAddVehicle,
}: ICustomerVehiclesListProps) {
  return (
    <div>
      {customer.vehicles.length === 0 ? (
        <span className='text-text-muted'>Nenhum veículo</span>
      ) : (
        <div className='flex flex-col gap-1'>
          {customer.vehicles.map((vehicle) => (
            <div key={vehicle.id} className='flex items-center gap-1.5'>
              <span className='rounded-[4px] border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]'>
                {vehicle.plate}
              </span>
              <span>
                {vehicle.brand} {vehicle.model} ·{' '}
                {vehicle.current_mileage.toLocaleString('pt-BR')} km
              </span>
              {canManageCustomers && (
                <button
                  type='button'
                  onClick={() => onEditVehicle(vehicle)}
                  aria-label={`Editar ${vehicle.plate}`}
                  className='text-text-muted transition-colors hover:text-clay'
                >
                  <Pencil size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {canManageCustomers && (
        <button
          type='button'
          onClick={onAddVehicle}
          className='mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-clay hover:underline'
        >
          <Plus size={13} />
          Adicionar veículo
        </button>
      )}
    </div>
  );
}
// ============ FIM LISTA DE VEÍCULOS DO CLIENTE ============

export default function ClientesVeiculosPage() {
  const queryClient = useQueryClient();
  const { canManageCustomers, canDeleteCustomer } = usePermissions();

  // FUNCTIONS
  const [page, setPage] = useState(1);

  // Dois estados separados pra busca: `searchInput` reflete cada tecla
  // digitada (o campo precisa responder na hora), `searchParam` só muda
  // depois do debounce e é o que de fato entra na queryKey/chamada à
  // API — ver useEffect abaixo.
  const [searchInput, setSearchInput] = useState('');
  const [searchParam, setSearchParam] = useState('');
  // Switch "Mostrar removidos" — mesmo racional de /equipe: exclusivo
  // com a listagem ativa, a API só aceita um valor de `active` por vez.
  const [showRemoved, setShowRemoved] = useState(false);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setSearchParam(searchInput);
      // Toda busca nova volta pra página 1 — continuar na página 3 de
      // uma busca diferente poderia mostrar uma página vazia mesmo
      // havendo resultado (ex: a busca nova só tem 1 página).
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [searchInput]);

  const { data, isLoading } = useCustomers({
    page,
    perPage: PER_PAGE,
    searchParam,
    active: showRemoved ? 'false' : undefined,
  });
  // END FUNCTIONS

  // ============ MODAL: CADASTRO COMBINADO (cliente + 1º veículo) ============
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  const {
    control: createControl,
    handleSubmit: handleCreateSubmit,
    reset: resetCreateForm,
    watch: watchCreateForm,
    setValue: setCreateFormValue,
  } = useForm<ICreateCustomerWithVehicleFormData>({
    resolver: zodResolver(createCustomerWithVehicleFormSchema),
    defaultValues: {
      customerName: '',
      customerDocument: '',
      customerPhone: '',
      customerEmail: '',
      customerAddressStreet: '',
      customerAddressNumber: '',
      customerAddressComplement: '',
      customerAddressNeighborhood: '',
      customerAddressCity: '',
      customerAddressState: '',
      customerAddressZipCode: '',
      vehiclePlate: '',
      vehicleBrand: '',
      vehicleModel: '',
      vehicleYear: '',
      vehicleColor: '',
      vehicleChassisNumber: '',
      vehicleCurrentMileage: '' as unknown as number,
    },
  });

  // Busca endereço via ViaCEP — mesmo código do Signup/Configurações
  // (ver comentário lá).
  const [
    isLoadingSearchCreateAddressByZipCode,
    setIsLoadingSearchCreateAddressByZipCode,
  ] = useState(false);
  const createAddressZipCodeField = watchCreateForm('customerAddressZipCode');

  const handleSearchCreateAddressByZipCode = useCallback(async () => {
    if (!createAddressZipCodeField) {
      toast.error('Informe um CEP pra buscar.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
      return;
    }

    try {
      setIsLoadingSearchCreateAddressByZipCode(true);

      const response = await axios.get(
        `https://viacep.com.br/ws/${createAddressZipCodeField}/json/`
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

      setCreateFormValue('customerAddressStreet', logradouro);
      setCreateFormValue('customerAddressNeighborhood', bairro);
      setCreateFormValue('customerAddressCity', localidade);
      setCreateFormValue('customerAddressState', uf);
    } catch {
      toast.error('CEP inválido.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
    } finally {
      setIsLoadingSearchCreateAddressByZipCode(false);
    }
  }, [createAddressZipCodeField, setCreateFormValue]);

  // MUTATION CREATE CUSTOMER WITH VEHICLE
  const {
    mutateAsync: createCustomerWithVehicleMutate,
    isPending: isLoadingCreate,
  } = useMutation({
    // Encadeada de propósito (POST /customers, depois POST /vehicles com
    // o customerId que voltou) — a API não tem um endpoint combinado pra
    // isso (ver decisão registrada no CLAUDE.md da API, "Veículos
    // embutidos em Customer").
    mutationFn: async ({
      customerName,
      customerDocument,
      customerPhone,
      customerEmail,
      customerAddressStreet,
      customerAddressNumber,
      customerAddressComplement,
      customerAddressNeighborhood,
      customerAddressCity,
      customerAddressState,
      customerAddressZipCode,
      vehiclePlate,
      vehicleBrand,
      vehicleModel,
      vehicleYear,
      vehicleColor,
      vehicleChassisNumber,
      vehicleCurrentMileage,
    }: ICreateCustomerWithVehicleFormData) => {
      const customerResponse = await api.post('/customers', {
        name: customerName,
        document: customerDocument,
        phone: customerPhone,
        email: customerEmail || null,
        addressStreet: customerAddressStreet || null,
        addressNumber: customerAddressNumber || null,
        addressComplement: customerAddressComplement || null,
        addressNeighborhood: customerAddressNeighborhood || null,
        addressCity: customerAddressCity || null,
        addressState: customerAddressState || null,
        addressZipCode: customerAddressZipCode || null,
      });

      const customerId = customerResponse.data.customer.id as string;

      // Placas brasileiras são sempre maiúsculas — normaliza aqui (a
      // API não faz isso sozinha), em vez de confiar que a pessoa vai
      // digitar maiúsculo.
      try {
        await api.post('/vehicles', {
          plate: vehiclePlate.toUpperCase(),
          brand: vehicleBrand,
          model: vehicleModel,
          year: Number(vehicleYear),
          color: vehicleColor || null,
          chassisNumber: vehicleChassisNumber || null,
          customerId,
          currentMileage: vehicleCurrentMileage,
        });
      } catch {
        // Cliente já existe nesse ponto — sinaliza isso pro onError
        // tratar diferente de uma falha "nada foi salvo".
        throw new VehicleCreationFailedError(customerName);
      }
    },
    onSuccess: () => {
      toast.success('Cliente e veículo cadastrados.', {
        position: 'bottom-center',
        autoClose: 4000,
      });

      queryClient.invalidateQueries({ queryKey: ['customers'] });
      setIsCreateModalOpen(false);
      resetCreateForm();
    },
    onError: (error) => {
      if (error instanceof VehicleCreationFailedError) {
        toast.error(
          `${error.customerName} foi cadastrado, mas o veículo não pôde ser salvo — use "Adicionar veículo" na linha dele pra tentar de novo.`,
          { position: 'bottom-center', autoClose: 7000 }
        );

        // O cliente foi criado de verdade — a lista precisa refletir
        // isso mesmo o veículo tendo falhado.
        queryClient.invalidateQueries({ queryKey: ['customers'] });
        setIsCreateModalOpen(false);
        resetCreateForm();
        return;
      }

      toast.error(
        'Não foi possível cadastrar o cliente — confira os dados e tente de novo.',
        { position: 'bottom-center', autoClose: 5000 }
      );
    },
  });
  // END MUTATION CREATE CUSTOMER WITH VEHICLE

  const handleCreateCustomerWithVehicle: SubmitHandler<
    ICreateCustomerWithVehicleFormData
  > = async (formData) => {
    try {
      await createCustomerWithVehicleMutate(formData);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };
  // ============ FIM MODAL: CADASTRO COMBINADO ============

  // ============ MODAL: EDITAR CLIENTE ============
  // `null` = modal fechado; um ICustomer = modal aberto, editando ESSE
  // cliente. Guardar o cliente inteiro (não só um id) evita precisar
  // procurar ele nos dados já carregados quando o form precisa ser
  // preenchido — e dá pra mostrar o documento (somente leitura) sem
  // chamada nenhuma extra.
  const [editingCustomer, setEditingCustomer] = useState<ICustomer | null>(
    null
  );

  const {
    control: editControl,
    handleSubmit: handleEditSubmit,
    reset: resetEditForm,
    watch: watchEditForm,
    setValue: setEditFormValue,
  } = useForm<IEditCustomerFormData>({
    resolver: zodResolver(editCustomerFormSchema),
    defaultValues: {
      name: '',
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

  // Preenche o formulário assim que um cliente é escolhido pra editar
  // (reset() troca os valores E limpa erros/estado "dirty" de uma
  // edição anterior — mesmo padrão de Configurações pro form da
  // oficina).
  useEffect(() => {
    if (!editingCustomer) {
      return;
    }

    resetEditForm({
      name: editingCustomer.name,
      phone: editingCustomer.phone ?? '',
      email: editingCustomer.email ?? '',
      addressStreet: editingCustomer.address.street ?? '',
      addressNumber: editingCustomer.address.number ?? '',
      addressComplement: editingCustomer.address.complement ?? '',
      addressNeighborhood: editingCustomer.address.neighborhood ?? '',
      addressCity: editingCustomer.address.city ?? '',
      addressState: editingCustomer.address.state ?? '',
      addressZipCode: editingCustomer.address.zip_code ?? '',
    });
  }, [editingCustomer, resetEditForm]);

  // Busca endereço via ViaCEP — mesmo código do form de cadastro acima.
  const [
    isLoadingSearchEditAddressByZipCode,
    setIsLoadingSearchEditAddressByZipCode,
  ] = useState(false);
  const editAddressZipCodeField = watchEditForm('addressZipCode');

  const handleSearchEditAddressByZipCode = useCallback(async () => {
    if (!editAddressZipCodeField) {
      toast.error('Informe um CEP pra buscar.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
      return;
    }

    try {
      setIsLoadingSearchEditAddressByZipCode(true);

      const response = await axios.get(
        `https://viacep.com.br/ws/${editAddressZipCodeField}/json/`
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

      setEditFormValue('addressStreet', logradouro);
      setEditFormValue('addressNeighborhood', bairro);
      setEditFormValue('addressCity', localidade);
      setEditFormValue('addressState', uf);
    } catch {
      toast.error('CEP inválido.', {
        position: 'bottom-center',
        autoClose: 4000,
      });
    } finally {
      setIsLoadingSearchEditAddressByZipCode(false);
    }
  }, [editAddressZipCodeField, setEditFormValue]);

  // MUTATION UPDATE CUSTOMER
  const { mutateAsync: updateCustomerMutate, isPending: isLoadingEdit } =
    useMutation({
      mutationFn: async ({
        name,
        phone,
        email,
        addressStreet,
        addressNumber,
        addressComplement,
        addressNeighborhood,
        addressCity,
        addressState,
        addressZipCode,
      }: IEditCustomerFormData) => {
        if (!editingCustomer) {
          return;
        }

        await api.put('/customers', {
          id: editingCustomer.id,
          name,
          phone,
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
        toast.success('Cliente atualizado.', {
          position: 'bottom-center',
          autoClose: 4000,
        });

        queryClient.invalidateQueries({ queryKey: ['customers'] });
        setEditingCustomer(null);
      },
      onError: () => {
        toast.error('Não foi possível salvar as alterações do cliente.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });
  // END MUTATION UPDATE CUSTOMER

  const handleEditCustomer: SubmitHandler<IEditCustomerFormData> = async (
    formData
  ) => {
    try {
      await updateCustomerMutate(formData);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };
  // ============ FIM MODAL: EDITAR CLIENTE ============

  // ============ EXCLUIR CLIENTE ============
  // `null` = nenhum pedido de exclusão em andamento; um ICustomer = o
  // AlertDialog de confirmação está aberto pra ESSE cliente. Não é um
  // form — é uma ação direta (sem RHF), mesmo padrão das mutations de
  // plano em Configurações (upgradeToPro/cancelSubscription), que também
  // não vêm de um <form>.
  const [customerToDelete, setCustomerToDelete] = useState<ICustomer | null>(
    null
  );

  // MUTATION DELETE CUSTOMER
  const { mutateAsync: deleteCustomerMutate, isPending: isLoadingDelete } =
    useMutation({
      mutationFn: async () => {
        if (!customerToDelete) {
          return;
        }

        await api.delete(`/customers/${customerToDelete.id}`);
      },
      onSuccess: () => {
        // A API não diz se foi exclusão de verdade ou anonimização (ver
        // DELETE /customers/{id} no openapi.yaml da API) — "removido" é
        // verdade nos dois casos, sem prometer um dos dois.
        toast.success('Cliente removido.', {
          position: 'bottom-center',
          autoClose: 4000,
        });

        queryClient.invalidateQueries({ queryKey: ['customers'] });
        setCustomerToDelete(null);
      },
      onError: () => {
        toast.error('Não foi possível remover o cliente.', {
          position: 'bottom-center',
          autoClose: 5000,
        });
      },
    });
  // END MUTATION DELETE CUSTOMER

  const handleDeleteCustomer = useCallback(async () => {
    try {
      await deleteCustomerMutate();
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  }, [deleteCustomerMutate]);
  // ============ FIM EXCLUIR CLIENTE ============

  // ============ MODAL: ADICIONAR/EDITAR VEÍCULO ============
  const [vehicleModal, setVehicleModal] = useState<IVehicleModalState | null>(
    null
  );

  const {
    control: vehicleControl,
    handleSubmit: handleVehicleSubmit,
    reset: resetVehicleForm,
  } = useForm<IVehicleFormData>({
    resolver: zodResolver(vehicleFormSchema),
    defaultValues: {
      plate: '',
      brand: '',
      model: '',
      year: '',
      color: '',
      chassisNumber: '',
      currentMileage: '' as unknown as number,
    },
  });

  // Modo 'create': limpa o form assim que o modal abre. Modo 'edit':
  // preenche direto com o veículo que já veio na linha clicada
  // (vehicleModal.vehicle) — nenhuma chamada à API precisa terminar
  // antes, diferente da primeira versão disso (ver histórico).
  useEffect(() => {
    if (!vehicleModal) {
      return;
    }

    if (vehicleModal.mode === 'create') {
      resetVehicleForm({
        plate: '',
        brand: '',
        model: '',
        year: '',
        color: '',
        chassisNumber: '',
        currentMileage: '' as unknown as number,
      });
      return;
    }

    const { vehicle } = vehicleModal;

    resetVehicleForm({
      plate: vehicle.plate ?? '',
      brand: vehicle.brand,
      model: vehicle.model,
      // Veículo cadastrado antes do ano virar obrigatório (02/12/2026)
      // pode não ter nenhum valor salvo — nasce vazio, forçando escolha
      // ativa antes de salvar de novo, igual ao resto do form.
      year: vehicle.year ? String(vehicle.year) : '',
      color: vehicle.color ?? '',
      chassisNumber: vehicle.chassis_number ?? '',
      currentMileage: vehicle.current_mileage,
    });
  }, [vehicleModal, resetVehicleForm]);

  // MUTATION SAVE VEHICLE (cadastro OU edição, conforme vehicleModal.mode)
  const { mutateAsync: saveVehicleMutate, isPending: isLoadingSaveVehicle } =
    useMutation({
      mutationFn: async ({
        plate,
        brand,
        model,
        year,
        color,
        chassisNumber,
        currentMileage,
      }: IVehicleFormData) => {
        if (!vehicleModal) {
          return;
        }

        if (vehicleModal.mode === 'create') {
          await api.post('/vehicles', {
            // Placas brasileiras são sempre maiúsculas — mesma
            // normalização do cadastro combinado.
            plate: plate.toUpperCase(),
            brand,
            model,
            year: Number(year),
            color: color || null,
            chassisNumber: chassisNumber || null,
            customerId: vehicleModal.customerId,
            currentMileage,
          });
          return;
        }

        // mode === 'edit' — precisa do customerId ATUAL do veículo
        // (PUT /vehicles exige esse campo mesmo sem trocar de cliente,
        // ver openapi.yaml) — vem de vehicleModal.vehicle, não do form
        // (plate/customerId não são editáveis aqui, só exibidos).
        await api.put('/vehicles', {
          id: vehicleModal.vehicle.id,
          brand,
          model,
          year: Number(year),
          color: color || null,
          chassisNumber: chassisNumber || null,
          customerId: vehicleModal.vehicle.customer_id,
          currentMileage,
        });
      },
      onSuccess: () => {
        toast.success(
          vehicleModal?.mode === 'create'
            ? 'Veículo cadastrado.'
            : 'Veículo atualizado.',
          { position: 'bottom-center', autoClose: 4000 }
        );

        queryClient.invalidateQueries({ queryKey: ['customers'] });
        setVehicleModal(null);
      },
      onError: (error) => {
        // Mesmo padrão já usado pro CNPJ duplicado em Configurações —
        // nunca mostrar a mensagem crua da API (vem em inglês), sempre
        // uma em PT-BR própria. O único 400 alcançável aqui no cadastro
        // é placa já usada por outro veículo desta workshop
        // (VehicleAlreadyExistsError, ver create-vehicle.controller.ts
        // na API) — bug real encontrado testando: antes, esse 400 caía
        // na mensagem genérica, escondendo o motivo de verdade.
        const message =
          vehicleModal?.mode === 'create' &&
          axios.isAxiosError(error) &&
          error.response?.status === 400
            ? 'Já existe um veículo com essa placa cadastrado nesta oficina.'
            : 'Não foi possível salvar o veículo — confira os dados e tente de novo.';

        toast.error(message, { position: 'bottom-center', autoClose: 5000 });
      },
    });
  // END MUTATION SAVE VEHICLE

  const handleSaveVehicle: SubmitHandler<IVehicleFormData> = async (
    formData
  ) => {
    try {
      await saveVehicleMutate(formData);
    } catch {
      // erro já tratado no onError da mutation acima.
    }
  };
  // ============ FIM MODAL: ADICIONAR/EDITAR VEÍCULO ============

  // Vazio "de verdade" (nunca cadastrou ninguém) é diferente de "essa
  // busca não encontrou nada" — só mostra o estado vazio ilustrado
  // (com CTA de cadastro) no primeiro caso; o segundo mostra uma
  // mensagem simples dentro da própria tabela.
  const isTrulyEmpty =
    !isLoading && data?.totalCount === 0 && searchParam === '' && !showRemoved;

  return (
    <AppShell
      title='Clientes & Veículos'
      subtitle='Cadastro de clientes e veículos vinculados'
    >
      <Head>
        <title>Clientes & Veículos | ArgilaAuto</title>
      </Head>

      {/* Switch "Mostrar removidos" — fica FORA do `isTrulyEmpty ? ... :
          ...` de propósito (bug real encontrado testando: com 0 clientes
          ativos, a tela cai no card de boas-vindas, que não tem switch
          nenhum — sem isso, não haveria como alcançar os clientes
          removidos quando não sobra nenhum cliente ativo). Sempre visível
          pros 3 papéis (só criar/editar/excluir são restritos, listar
          não). Ligar troca `isTrulyEmpty` pra `false` (ver sua definição
          abaixo, `&& !showRemoved`), revelando a lista normal — que
          busca `active=false` e mostra "Nenhum cliente removido." se não
          houver nenhum. */}
      <div className='mb-3 flex w-fit items-center gap-2.5 text-[13px] text-text-muted'>
        <Switch
          aria-label='Mostrar removidos'
          checked={showRemoved}
          onCheckedChange={(checked) => {
            setShowRemoved(checked);
            setPage(1);
          }}
        />
        Mostrar removidos
      </div>

      {isTrulyEmpty ? (
        <div className='rounded-[10px] border border-border bg-surface p-10 text-center shadow-[0_1px_2px_rgba(43,36,32,0.06),0_8px_24px_-12px_rgba(43,36,32,0.14)]'>
          <h3 className='font-display text-lg font-bold'>
            Nenhum cliente cadastrado
          </h3>
          <p className='mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-text-muted'>
            Cadastre o primeiro cliente da sua oficina pra começar a criar
            ordens de serviço.
          </p>
          {canManageCustomers && (
            <button
              type='button'
              onClick={() => setIsCreateModalOpen(true)}
              className={`mt-5 inline-flex ${buttonClassName('primary', 'w-auto px-5')}`}
            >
              <span className='inline-flex items-center gap-2'>
                <UserPlus size={18} />
                Cadastrar cliente
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className='rounded-[10px] border border-border bg-surface p-5'>
          {/* ===== BUSCA + CADASTRAR ===== */}
          <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
            <div className='relative w-full sm:max-w-xs'>
              <MagnifyingGlass
                size={16}
                className='pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted'
              />
              <input
                type='text'
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder='Buscar por nome, documento...'
                className='w-full rounded-[9px] border border-border-strong bg-background py-2.5 pr-3.5 pl-9 text-sm text-foreground outline-none focus:outline-2 focus:outline-clay focus:outline-offset-1'
              />
            </div>

            {canManageCustomers && (
              <button
                type='button'
                onClick={() => setIsCreateModalOpen(true)}
                className={buttonClassName('primary', 'w-auto px-5')}
              >
                <span className='inline-flex items-center gap-2'>
                  <UserPlus size={18} />
                  Cadastrar cliente
                </span>
              </button>
            )}
          </div>

          {!data || data.customers.length === 0 ? (
            // Estado "sem resultado" (lista vazia ou ainda carregando) —
            // cobre os dois layouts abaixo de uma vez, não precisa
            // duplicar essa mensagem na tabela E nos cards.
            <p className='mt-5 py-6 text-center text-text-muted'>
              {isLoading
                ? 'Carregando...'
                : showRemoved
                  ? 'Nenhum cliente removido.'
                  : 'Nenhum cliente encontrado pra essa busca.'}
            </p>
          ) : (
            <>
              {/* ===== TABELA (telas largas) =====
                  Mesmo breakpoint (880px) em que a sidebar colapsa pra
                  só ícones (ver AppShell/Menubar) — abaixo disso, mesmo
                  com a sidebar enxuta, 5 colunas não cabem sem rolagem
                  horizontal, daí os cards ao lado assumirem. Precisa
                  aparecer como classe literal (max-[880px]:...) pro
                  Tailwind conseguir gerar o CSS — ver CLAUDE.md,
                  pegadinha #1. */}
              <div className='mt-5 max-[880px]:hidden overflow-x-auto'>
                <table className='w-full border-collapse text-[13.5px]'>
                  <thead>
                    <tr className='border-b border-border text-left text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                      <th className='pb-2 pr-3'>Cliente</th>
                      <th className='pb-2 pr-3'>Documento</th>
                      <th className='pb-2 pr-3'>Telefone</th>
                      <th className='pb-2 pr-3'>Veículos</th>
                      <th className='pb-2'>Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((customer: ICustomer) => (
                      <tr
                        key={customer.id}
                        className='border-b border-border last:border-0 align-top'
                      >
                        <td className='py-2.5 pr-3 font-semibold'>
                          {customer.name}
                        </td>
                        <td className='py-2.5 pr-3 font-mono text-text-muted'>
                          {formatDocument(customer.document)}
                        </td>
                        <td className='py-2.5 pr-3 font-mono'>
                          {formatPhone(customer.phone)}
                        </td>
                        <td className='py-2.5 pr-3'>
                          <CustomerVehiclesList
                            customer={customer}
                            canManageCustomers={canManageCustomers}
                            onEditVehicle={(vehicle) =>
                              setVehicleModal({
                                mode: 'edit',
                                vehicle,
                                customerName: customer.name,
                              })
                            }
                            onAddVehicle={() =>
                              setVehicleModal({
                                mode: 'create',
                                customerId: customer.id,
                                customerName: customer.name,
                              })
                            }
                          />
                        </td>
                        <td className='py-2.5'>
                          {!customer.active ? (
                            <RemovedBadge />
                          ) : (
                            <div className='flex items-center gap-3'>
                              {canManageCustomers && (
                                <button
                                  type='button'
                                  onClick={() => setEditingCustomer(customer)}
                                  aria-label={`Editar ${customer.name}`}
                                  className='text-text-muted transition-colors hover:text-clay'
                                >
                                  <Pencil size={15} />
                                </button>
                              )}
                              {canDeleteCustomer && (
                                <button
                                  type='button'
                                  onClick={() => setCustomerToDelete(customer)}
                                  aria-label={`Excluir ${customer.name}`}
                                  className='text-text-muted transition-colors hover:text-crit'
                                >
                                  <Trash size={15} />
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* ===== CARDS (telas estreitas) =====
                  Um card por cliente, mesmo conteúdo da tabela só que
                  empilhado — nada de rolagem lateral. `hidden` é o
                  estado padrão (telas largas usam a tabela acima); só
                  liga abaixo de 880px. */}
              <div className='mt-5 hidden max-[880px]:flex flex-col gap-3'>
                {data.customers.map((customer: ICustomer) => (
                  <div
                    key={customer.id}
                    className='rounded-[10px] border border-border p-4'
                  >
                    <div className='flex items-start justify-between gap-2'>
                      <div className='min-w-0'>
                        <p className='font-semibold'>{customer.name}</p>
                        <p className='mt-0.5 font-mono text-[12.5px] text-text-muted'>
                          {formatDocument(customer.document)}
                        </p>
                        <p className='font-mono text-[12.5px]'>
                          {formatPhone(customer.phone)}
                        </p>
                      </div>
                      {!customer.active ? (
                        <RemovedBadge />
                      ) : (
                        <div className='flex shrink-0 items-center gap-3'>
                          {canManageCustomers && (
                            <button
                              type='button'
                              onClick={() => setEditingCustomer(customer)}
                              aria-label={`Editar ${customer.name}`}
                              className='text-text-muted transition-colors hover:text-clay'
                            >
                              <Pencil size={15} />
                            </button>
                          )}
                          {canDeleteCustomer && (
                            <button
                              type='button'
                              onClick={() => setCustomerToDelete(customer)}
                              aria-label={`Excluir ${customer.name}`}
                              className='text-text-muted transition-colors hover:text-crit'
                            >
                              <Trash size={15} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className='mt-3 border-t border-border pt-3'>
                      <p className='mb-1 text-[11px] font-bold uppercase tracking-[0.04em] text-text-muted'>
                        Veículos
                      </p>
                      <CustomerVehiclesList
                        customer={customer}
                        canManageCustomers={canManageCustomers}
                        onEditVehicle={(vehicle) =>
                          setVehicleModal({
                            mode: 'edit',
                            vehicle,
                            customerName: customer.name,
                          })
                        }
                        onAddVehicle={() =>
                          setVehicleModal({
                            mode: 'create',
                            customerId: customer.id,
                            customerName: customer.name,
                          })
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ===== PAGINAÇÃO ===== */}
          {data && data.totalCount > 0 && (
            <Pagination
              pageCurrent={page}
              totalCount={data.totalCount}
              perPage={PER_PAGE}
              onPageChange={setPage}
            />
          )}
        </div>
      )}

      {/* ===== MODAL: CADASTRO COMBINADO (cliente + 1º veículo) ===== */}
      <Dialog
        open={isCreateModalOpen}
        onOpenChange={(open) => {
          setIsCreateModalOpen(open);

          // Fechou sem salvar (Esc, clique fora, botão X) — limpa o
          // formulário, pra não reabrir com lixo de uma tentativa
          // anterior da próxima vez.
          if (!open) {
            resetCreateForm();
          }
        }}
        title='Cadastrar cliente'
        description='Dados do cliente e do primeiro veículo dele. Dá pra adicionar mais veículos depois, pela linha do cliente.'
      >
        <form
          onSubmit={handleCreateSubmit(handleCreateCustomerWithVehicle)}
          noValidate
        >
          <p className='mb-1 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
            Dados do cliente
          </p>

          <InputFormControl
            control={createControl}
            name='customerName'
            label='Nome'
            placeholder='Ex: Ricardo Almeida'
          />

          <InputMaskFormControl
            control={createControl}
            name='customerDocument'
            label='CPF ou CNPJ'
            // Array de máscaras candidatas — o IMask escolhe sozinho CPF
            // (11 dígitos) ou CNPJ (14) conforme a quantidade digitada
            // (ver comentário em InputMask/index.tsx).
            mask={[{ mask: '000.000.000-00' }, { mask: '00.000.000/0000-00' }]}
            placeholder='000.000.000-00'
          />

          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputMaskFormControl
                control={createControl}
                name='customerPhone'
                label='Telefone'
                mask='(00) 00000-0000'
                placeholder='(11) 99999-9999'
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='customerEmail'
                label='E-mail (opcional)'
                type='email'
                placeholder='cliente@email.com'
              />
            </div>
          </div>

          <p className='mt-6 mb-1 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
            Endereço
          </p>
          <div className='flex items-end gap-3'>
            <div className='flex-1'>
              <InputMaskFormControl
                control={createControl}
                name='customerAddressZipCode'
                label='CEP'
                mask='00000-000'
                unmask={false}
                placeholder='00000-000'
              />
            </div>
            {/* Sem margem extra no botão — ver signup/index.page.tsx pra
                explicação completa do bug de alinhamento que o
                `div.mb-4` causava aqui (corrigido 03/12/2026). */}
            <Button
              type='button'
              onClick={handleSearchCreateAddressByZipCode}
              disabled={isLoadingSearchCreateAddressByZipCode}
              className='w-auto! px-4'
            >
              <MagnifyingGlass size={18} />
            </Button>
          </div>
          <div className='flex gap-3'>
            <div className='flex-3'>
              <InputFormControl
                control={createControl}
                name='customerAddressStreet'
                label='Rua'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='customerAddressNumber'
                label='Número'
                placeholder='123'
              />
            </div>
          </div>
          <InputFormControl
            control={createControl}
            name='customerAddressComplement'
            label='Complemento (opcional)'
            placeholder='Sala, bloco, etc.'
          />
          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='customerAddressNeighborhood'
                label='Bairro'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='customerAddressCity'
                label='Cidade'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
          </div>
          <div className='w-20'>
            <InputFormControl
              control={createControl}
              name='customerAddressState'
              label='UF'
              placeholder='UF'
              disabled
            />
          </div>

          <p className='mt-6 mb-1 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
            Dados do 1º veículo
          </p>

          <div className='flex gap-3'>
            <div className='flex-2'>
              <InputFormControl
                control={createControl}
                name='vehiclePlate'
                label='Placa'
                placeholder='ABC1D23'
                uppercase
              />
            </div>
            <div className='flex-1'>
              <SelectPickerFormControl
                control={createControl}
                name='vehicleYear'
                label='Ano'
                placeholder='Selecione'
                data={VEHICLE_YEAR_OPTIONS}
              />
            </div>
          </div>

          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='vehicleBrand'
                label='Marca'
                placeholder='Honda'
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='vehicleModel'
                label='Modelo'
                placeholder='Civic'
              />
            </div>
          </div>

          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='vehicleColor'
                label='Cor (opcional)'
                placeholder='Prata'
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={createControl}
                name='vehicleChassisNumber'
                label='Chassi (opcional)'
                placeholder='9BWZZZ...'
              />
            </div>
          </div>

          {/* `min={0}` trava as setinhas do input number pra não
              descerem de zero — pedido do usuário (03/12/2026): o Zod já
              bloqueava negativo com mensagem de erro, mas dava pra
              CHEGAR a um valor negativo clicando na setinha pra baixo a
              partir de 0 (o navegador decrementa sem limite nenhum sem
              esse atributo). Quilometragem nunca é negativa. */}
          <InputFormControl
            control={createControl}
            name='vehicleCurrentMileage'
            label='Quilometragem atual'
            type='number'
            min={0}
            placeholder='0'
          />

          <div className='mt-6'>
            <Button type='submit' disabled={isLoadingCreate}>
              {isLoadingCreate ? 'Cadastrando...' : 'Cadastrar'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* ===== MODAL: EDITAR CLIENTE ===== */}
      <Dialog
        open={editingCustomer !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingCustomer(null);
          }
        }}
        title='Editar cliente'
        description='Documento não é editável depois do cadastro.'
      >
        <form onSubmit={handleEditSubmit(handleEditCustomer)} noValidate>
          <div className='mt-4'>
            <label
              htmlFor='edit-customer-document'
              className='mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'
            >
              CPF ou CNPJ
            </label>
            <input
              id='edit-customer-document'
              value={
                editingCustomer ? formatDocument(editingCustomer.document) : ''
              }
              disabled
              className='w-full rounded-[9px] border border-border-strong bg-surface-2 px-3.5 py-2.5 text-sm text-text-muted outline-none'
            />
          </div>

          <InputFormControl
            control={editControl}
            name='name'
            label='Nome'
            placeholder='Ex: Ricardo Almeida'
          />

          <InputMaskFormControl
            control={editControl}
            name='phone'
            label='Telefone'
            mask='(00) 00000-0000'
            placeholder='(11) 99999-9999'
          />

          <InputFormControl
            control={editControl}
            name='email'
            label='E-mail (opcional)'
            type='email'
            placeholder='cliente@email.com'
          />

          <p className='mt-6 mb-1 text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'>
            Endereço
          </p>
          <div className='flex items-end gap-3'>
            <div className='flex-1'>
              <InputMaskFormControl
                control={editControl}
                name='addressZipCode'
                label='CEP'
                mask='00000-000'
                unmask={false}
                placeholder='00000-000'
              />
            </div>
            {/* Sem margem extra no botão — ver signup/index.page.tsx pra
                explicação completa do bug de alinhamento que o
                `div.mb-4` causava aqui (corrigido 03/12/2026). */}
            <Button
              type='button'
              onClick={handleSearchEditAddressByZipCode}
              disabled={isLoadingSearchEditAddressByZipCode}
              className='w-auto! px-4'
            >
              <MagnifyingGlass size={18} />
            </Button>
          </div>
          <div className='flex gap-3'>
            <div className='flex-3'>
              <InputFormControl
                control={editControl}
                name='addressStreet'
                label='Rua'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={editControl}
                name='addressNumber'
                label='Número'
                placeholder='123'
              />
            </div>
          </div>
          <InputFormControl
            control={editControl}
            name='addressComplement'
            label='Complemento (opcional)'
            placeholder='Sala, bloco, etc.'
          />
          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={editControl}
                name='addressNeighborhood'
                label='Bairro'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={editControl}
                name='addressCity'
                label='Cidade'
                placeholder='Preenchido pelo CEP'
                disabled
              />
            </div>
          </div>
          <div className='w-20'>
            <InputFormControl
              control={editControl}
              name='addressState'
              label='UF'
              placeholder='UF'
              disabled
            />
          </div>

          <div className='mt-6'>
            <Button type='submit' disabled={isLoadingEdit}>
              {isLoadingEdit ? 'Salvando...' : 'Salvar'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* ===== MODAL: ADICIONAR/EDITAR VEÍCULO ===== */}
      <Dialog
        open={vehicleModal !== null}
        onOpenChange={(open) => {
          if (!open) {
            setVehicleModal(null);
          }
        }}
        title={
          vehicleModal?.mode === 'create'
            ? 'Adicionar veículo'
            : 'Editar veículo'
        }
        description={
          vehicleModal ? `Veículo de ${vehicleModal.customerName}.` : ''
        }
      >
        <form onSubmit={handleVehicleSubmit(handleSaveVehicle)} noValidate>
          <div className='flex gap-3'>
            <div className='flex-2'>
              <InputFormControl
                control={vehicleControl}
                name='plate'
                label='Placa'
                placeholder='ABC1D23'
                // Só editável no cadastro — PUT /vehicles não aceita
                // mudar a placa (campo âncora, ver schema vehicleFormSchema).
                disabled={vehicleModal?.mode === 'edit'}
                uppercase
              />
            </div>
            <div className='flex-1'>
              <SelectPickerFormControl
                control={vehicleControl}
                name='year'
                label='Ano'
                placeholder='Selecione'
                data={VEHICLE_YEAR_OPTIONS}
              />
            </div>
          </div>

          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={vehicleControl}
                name='brand'
                label='Marca'
                placeholder='Honda'
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={vehicleControl}
                name='model'
                label='Modelo'
                placeholder='Civic'
              />
            </div>
          </div>

          <div className='flex gap-3'>
            <div className='flex-1'>
              <InputFormControl
                control={vehicleControl}
                name='color'
                label='Cor (opcional)'
                placeholder='Prata'
              />
            </div>
            <div className='flex-1'>
              <InputFormControl
                control={vehicleControl}
                name='chassisNumber'
                label='Chassi (opcional)'
                placeholder='9BWZZZ...'
              />
            </div>
          </div>

          {/* min={0} — ver comentário no mesmo campo do cadastro
              combinado (vehicleCurrentMileage), acima. */}
          <InputFormControl
            control={vehicleControl}
            name='currentMileage'
            label='Quilometragem atual'
            type='number'
            min={0}
            placeholder='0'
          />

          <div className='mt-6'>
            <Button type='submit' disabled={isLoadingSaveVehicle}>
              {isLoadingSaveVehicle ? 'Salvando...' : 'Salvar'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* ===== CONFIRMAR EXCLUSÃO DE CLIENTE ===== */}
      <AlertDialog
        open={customerToDelete !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCustomerToDelete(null);
          }
        }}
        title='Excluir cliente'
        description={
          customerToDelete
            ? `Tem certeza que quer excluir ${customerToDelete.name}? Se não houver nenhuma ordem de serviço no histórico, cliente e veículos são apagados de vez. Se houver, os dados pessoais são anonimizados (o histórico de OS continua intacto).`
            : ''
        }
        tone='destructive'
        confirmLabel='Excluir'
        confirmLoadingLabel='Excluindo...'
        isLoading={isLoadingDelete}
        onConfirm={handleDeleteCustomer}
      />
    </AppShell>
  );
}

export const getServerSideProps = withSSRAuth(async () => {
  return {
    props: {},
  };
});
