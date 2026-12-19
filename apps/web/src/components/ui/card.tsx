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
