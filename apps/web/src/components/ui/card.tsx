import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export const Card = forwardRef<HTMLElement, HTMLAttributes<HTMLElement>>(function Card(
  { className, ...props },
  ref,
) {
  return (
    <section
      ref={ref}
      className={cn("surface-card rounded-2xl text-ink", className)}
      {...props}
    />
  );
});

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-wrap items-center justify-between gap-2 pb-3.5 mb-3.5 border-b border-ink-faint", className)}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn("m-0 text-sm font-bold tracking-[0.04em] text-ink", className)} {...props} />;
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("min-w-0", className)} {...props} />;
}

export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("pt-3 border-t border-ink-faint flex items-center justify-between gap-2", className)}
      {...props}
    />
  );
}
