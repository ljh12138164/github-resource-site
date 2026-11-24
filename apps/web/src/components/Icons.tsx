import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  Search,
  SlidersHorizontal,
} from "lucide-react";

export function ArrowOutIcon({ size = 16 }: { size?: number }) {
  return <ArrowUpRight size={size} aria-hidden="true" className="shrink-0" />;
}

export function ArrowBackIcon({ size = 16 }: { size?: number }) {
  return <ArrowLeft size={size} aria-hidden="true" className="shrink-0" />;
}

export function CopyIcon({ size = 15 }: { size?: number }) {
  return <Copy size={size} aria-hidden="true" className="shrink-0" />;
}

export function CheckIcon({ size = 15 }: { size?: number }) {
  return <Check size={size} aria-hidden="true" className="shrink-0" />;
}

export function SearchIcon({ size = 16 }: { size?: number }) {
  return <Search size={size} aria-hidden="true" className="shrink-0" />;
}

export function SlidersIcon({ size = 16 }: { size?: number }) {
  return <SlidersHorizontal size={size} aria-hidden="true" className="shrink-0" />;
}

export function ChevronDownIcon({ size = 15, className = "" }: { size?: number; className?: string }) {
  return <ChevronDown size={size} aria-hidden="true" className={`shrink-0 ${className}`} />;
}

export function DownloadIcon({ size = 13 }: { size?: number }) {
  return <Download size={size} aria-hidden="true" className="shrink-0" />;
}
