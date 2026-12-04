import * as RadixSelect from '@radix-ui/react-select';
import { CaretDown, CaretUp, Check } from 'phosphor-react';

// Reconstruído a partir do template antigo (ver CLAUDE.md, "Componentes
// legados ainda quebrados") — só faltava `tailwind-variants` (já
// instalado em 29/10) e os tokens de cor SCREAMING_CASE que não existem
// mais (`bg-DARK_BLUE_900`, `text-WHITE`, `text-OFF_WHITE_500`,
// `border-RED_500`...). Reescrito com os tokens atuais e o mesmo "visual
// de input" (label acima, borda, raio) já usado em Form/Input — primeiro
// uso de verdade do componente no projeto (ver src/pages/produtos, select
// de `maintenanceCategory`).
interface ISelectPickerOption {
  label: string;
  value: string;
}

interface ISelectPickerProps {
  // Precisa casar com o `id` do Trigger abaixo pra atender a regra de
  // acessibilidade "label precisa estar associado a um controle" (Biome
  // `noLabelWithoutControl`) — o Radix não gera um `<select>` nativo por
  // baixo, então o `htmlFor`/`id` tem que ser escrito à mão.
  id: string;
  label: string;
  placeholder?: string;
  data: ISelectPickerOption[];
  value: string;
  error?: string;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}

export function SelectPicker({
  id,
  label,
  placeholder,
  data,
  value,
  error,
  disabled,
  onValueChange,
}: ISelectPickerProps) {
  return (
    <div className='mt-4'>
      <label
        htmlFor={id}
        className='mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-muted'
      >
        {label}
      </label>

      <RadixSelect.Root
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
      >
        <RadixSelect.Trigger
          id={id}
          className='flex w-full items-center justify-between rounded-[9px] border border-border-strong bg-background px-3.5 py-2.5 text-sm text-foreground outline-none focus:outline-2 focus:outline-clay focus:outline-offset-1 disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-text-muted data-[placeholder]:text-text-faint'
        >
          <RadixSelect.Value placeholder={placeholder} />
          <RadixSelect.Icon className='text-text-muted'>
            <CaretDown size={16} />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>

        <RadixSelect.Portal>
          <RadixSelect.Content
            position='popper'
            sideOffset={4}
            className='z-50 overflow-hidden rounded-[9px] border border-border bg-surface shadow-[0_8px_24px_-12px_rgba(43,36,32,0.3)]'
          >
            {/* `overflow-y-auto` é o que de fato liga a rolagem — sem
                isso, o `max-h-72` sozinho só corta as opções que não
                cabem (inacessíveis, sem barra nenhuma), não limita com
                scroll. Bug real visto em Peça/Serviço (17 categorias de
                manutenção, só ~8 cabiam) — corrigido 03/12/2026.
                `ScrollUpButton`/`ScrollDownButton` abaixo foram
                adicionados na mesma correção, depois do usuário notar
                que a rolagem funcionava mas não tinha NENHUMA pista
                visual disso — a barra de rolagem nativa do navegador
                fica praticamente invisível no tema escuro deste projeto
                (cor baixo-contraste contra `bg-surface`). Esses dois
                componentes são o padrão do próprio Radix pra esse
                problema: uma seta aparece no topo/fundo da lista só
                quando tem mais opção pra ver naquela direção — não
                depende de como o navegador desenha a barra nativa. */}
            <RadixSelect.ScrollUpButton className='flex h-6 cursor-pointer items-center justify-center text-text-muted'>
              <CaretUp size={14} />
            </RadixSelect.ScrollUpButton>
            <RadixSelect.Viewport className='max-h-72 overflow-y-auto p-1'>
              {data.map((item) => (
                <RadixSelect.Item
                  key={item.value}
                  value={item.value}
                  className='relative flex h-9 cursor-pointer items-center rounded-[7px] pl-8 pr-3 text-sm text-foreground outline-none select-none data-[highlighted]:bg-surface-2'
                >
                  <RadixSelect.ItemIndicator className='absolute left-2 inline-flex items-center'>
                    <Check size={15} className='text-clay' />
                  </RadixSelect.ItemIndicator>
                  <RadixSelect.ItemText>{item.label}</RadixSelect.ItemText>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
            <RadixSelect.ScrollDownButton className='flex h-6 cursor-pointer items-center justify-center text-text-muted'>
              <CaretDown size={14} />
            </RadixSelect.ScrollDownButton>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>

      {error && <p className='mt-1.5 text-xs text-danger'>{error}</p>}
    </div>
  );
}
