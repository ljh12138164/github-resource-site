import type { ComponentPropsWithoutRef } from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../../lib/utils.ts";

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;

export function SelectTrigger({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        "h-[44px] px-3.5 rounded-xl border border-ink-faint bg-paper-dim text-sm font-semibold text-ink whitespace-nowrap inline-flex items-center justify-between gap-2.5 min-w-[136px] cursor-pointer transition-colors hover:border-border-hover hover:bg-surface-focus data-[state=open]:border-signal-hover data-[state=open]:bg-surface-focus",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = "popper",
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={6}
        className={cn(
          "z-50 min-w-[152px] overflow-hidden rounded-xl border border-ink-faint bg-paper-dim p-1.5 text-ink",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="flex flex-col gap-0.5">
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        "relative flex w-full select-none items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm font-medium text-ink-muted outline-none cursor-pointer transition-colors data-[highlighted]:bg-surface-focus data-[highlighted]:text-ink data-[state=checked]:bg-surface-focus data-[state=checked]:text-ink data-[state=checked]:font-semibold",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="inline-flex items-center">
        <Check className="w-4 h-4 text-signal-hover" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}
