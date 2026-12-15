import type { ButtonHTMLAttributes } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils.ts";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap font-semibold cursor-pointer disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "keycap-primary",
        secondary: "keycap-secondary",
        outline: "border border-ink-faint bg-paper text-ink hover:border-border-hover hover:bg-surface-focus transition-colors active:translate-y-[1px]",
        verified: "border border-verified/50 bg-verified-bg text-verified-text hover:bg-verified hover:text-white transition-colors active:translate-y-[1px]",
        ghost: "border border-transparent bg-transparent text-ink-muted hover:bg-surface-focus hover:text-ink transition-colors",
        pill: "border border-ink-faint bg-paper-dim text-ink-muted hover:border-border-hover hover:text-ink transition-colors",
        pillActive: "border border-signal bg-signal text-white",
      },
      size: {
        default: "h-[40px] rounded-[10px] px-4 text-sm",
        sm: "h-9 rounded-[9px] px-3.5 text-xs",
        xs: "h-7 rounded-[7px] px-2.5 text-xs",
        pill: "h-8 rounded-full px-4 text-xs",
        lg: "h-[44px] rounded-[10px] px-5 text-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
