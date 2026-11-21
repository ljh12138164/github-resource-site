import type { ButtonHTMLAttributes } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils.ts";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap font-semibold transition-colors cursor-pointer disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "border border-signal-hover bg-signal text-white hover:bg-signal-hover",
        secondary: "border border-ink-faint bg-paper-dim text-ink hover:border-border-hover hover:bg-surface-focus",
        outline: "border border-ink-faint bg-paper text-ink hover:border-border-hover hover:bg-surface-focus",
        verified: "border border-verified bg-verified-bg text-verified-text hover:bg-verified hover:text-paper",
        ghost: "border border-transparent bg-transparent text-ink-muted hover:bg-surface-focus hover:text-ink",
        pill: "border border-ink-faint bg-paper-dim text-ink-muted hover:border-border-hover hover:text-ink",
        pillActive: "border border-ink bg-ink text-paper",
      },
      size: {
        default: "h-[42px] rounded-xl px-4 text-sm",
        sm: "h-9 rounded-lg px-3 text-xs",
        xs: "h-7 rounded-md px-2.5 text-xs",
        pill: "h-8 rounded-full px-4 text-[13px]",
        lg: "h-[44px] rounded-xl px-4 text-sm",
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
