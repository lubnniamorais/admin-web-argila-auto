// Enums de POST/GET /service-orders/{id}/checklist-photos (openapi.yaml,
// api-argila-auto) — usados pelo seletor de fase (SegmentedControl,
// Entrada/Saída) e pelo dropdown de categoria do formulário de upload em
// ServiceOrderDetailsModal, ver CLAUDE.md "Fotos de checklist".
export const CHECKLIST_PHASE_VALUES = ['CHECK_IN', 'CHECK_OUT'] as const;

export type IChecklistPhase = (typeof CHECKLIST_PHASE_VALUES)[number];

export const CHECKLIST_PHASE_LABEL: Record<IChecklistPhase, string> = {
  CHECK_IN: 'Entrada',
  CHECK_OUT: 'Saída',
};

// EXTERIOR_BODY (genérico, "lataria/carroceria") foi substituído em
// 06/12/2026 pelos 4 ângulos panorâmicos abaixo — decisão confirmada com
// o usuário: com os 4 ângulos cobertos, qualquer dano externo já
// aparece em algum deles. São exigidos (fase CHECK_IN) antes do 1º item
// ser adicionado — ver REQUIRED_CHECK_IN_PHOTO_CATEGORIES abaixo e
// addItemMutate em ordens-de-servico/index.page.tsx.
export const CHECKLIST_PHOTO_CATEGORY_VALUES = [
  'FRONT_VIEW',
  'REAR_VIEW',
  'LEFT_SIDE_VIEW',
  'RIGHT_SIDE_VIEW',
  'TIRES_WHEELS',
  'INTERIOR',
  'DASHBOARD_PANEL',
  'DOCUMENTS_ACCESSORIES',
  'OTHER',
] as const;

export type IChecklistPhotoCategory =
  (typeof CHECKLIST_PHOTO_CATEGORY_VALUES)[number];

export const CHECKLIST_PHOTO_CATEGORY_LABEL: Record<
  IChecklistPhotoCategory,
  string
> = {
  FRONT_VIEW: 'Frente',
  REAR_VIEW: 'Traseira',
  LEFT_SIDE_VIEW: 'Lateral esquerda',
  RIGHT_SIDE_VIEW: 'Lateral direita',
  TIRES_WHEELS: 'Pneus/rodas',
  INTERIOR: 'Interior',
  DASHBOARD_PANEL: 'Painel',
  DOCUMENTS_ACCESSORIES: 'Documentos/acessórios',
  OTHER: 'Outro',
};

// As 4 categorias obrigatórias de ENTRADA (fase CHECK_IN) antes do 1º
// item ser adicionado — mesma lista que REQUIRED_CHECK_IN_CATEGORIES na
// API (AddServiceOrderItemUseCase), repetida aqui só pra montar a
// mensagem de erro em PT-BR (ver addItemMutate) a partir de
// `details.missing_categories`.
export const REQUIRED_CHECK_IN_PHOTO_CATEGORIES: IChecklistPhotoCategory[] = [
  'FRONT_VIEW',
  'REAR_VIEW',
  'LEFT_SIDE_VIEW',
  'RIGHT_SIDE_VIEW',
];

// Pro SelectPickerFormControl do formulário de upload — mesmo formato de
// PAYMENT_METHOD_OPTIONS/MAINTENANCE_CATEGORY_OPTIONS.
export const CHECKLIST_PHOTO_CATEGORY_OPTIONS =
  CHECKLIST_PHOTO_CATEGORY_VALUES.map((value) => ({
    value,
    label: CHECKLIST_PHOTO_CATEGORY_LABEL[value],
  }));
