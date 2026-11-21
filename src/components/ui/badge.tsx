import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils.ts";

export const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-ink-faint bg-paper text-ink-muted",
        mono: "border-ink-faint bg-paper font-mono tabular-nums text-ink-muted",
        verified: "border-verified bg-verified-bg text-verified-text",
        signal: "border-signal-hover bg-signal-bg text-signal-hover",
        solid: "border-ink bg-ink text-paper font-semibold",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
