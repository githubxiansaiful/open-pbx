# ADR-0005: Enterprise UI/UX Design System and Responsive Quality Governance

- **Status:** Accepted (Permanent Project Requirement — Established in Phase 2, enforced through Phase 11)
- **Date:** 2026-12-28
- **Scope:** Visual identity, component architecture, accessibility, and mandatory viewport verification

## Context

`project.md` defines permanent UI/UX quality requirements alongside functional telephony phases. GTA PBX must look and behave like a commercial enterprise SaaS platform (Linear / Stripe Dashboard / Vercel aesthetic) rather than a legacy FreePBX UI or generic admin template, without altering the prescribed phased build order.

## Decision

1. **Design Direction and Tokens.**
   - Neutral, restrained enterprise palette with crisp hairline borders, balanced whitespace, clear typographic hierarchy, and zero gratuitous gradients, oversized headings, or fake decorative charts.
   - Primary font: **Geist** (`Geist` and `Geist Mono`, already installed via `next/font/google` in `app/layout.tsx`).
   - Full **light and dark mode** support with persistent user preference and zero flash of unstyled theme.
   - Shared semantic design tokens defined once in `app/globals.css` (Tailwind CSS v4 `@theme` tokens) for colors, surfaces, borders, spacing, radii, and status states.

2. **Component Stack (Introduced in Phase 2 & Extended as Modules Ship).**
   - Tailwind CSS v4 + shadcn/ui primitives + Lucide icons + Recharts (only when backed by real CDR/CEL/health data).
   - Reusable primitives: buttons, inputs, cards/KPI widgets, data tables (search, sort, filter, pagination, bulk actions), dialogs/confirmation modals, dropdowns, tooltips, tabs, navigation, status badges, toasts, loading skeletons, empty states, disconnected/stale banners, and error states.
   - PBX-specific clarity: distinct visual states for `available`, `ringing`, `busy`, `offline`, and `unregistered` endpoints; helper tooltips explaining telephony terms; explicit config validation/apply/rollback status; mandatory confirmations for destructive or call-impacting actions.

3. **Responsive & Accessibility Baseline.**
   - Responsive across desktop (`1080p`, `1440p`, `2560p` ultrawide), laptops, tablets, and mobile down to `320px` width without horizontal page overflow.
   - Desktop collapsible sidebar converts to a mobile drawer; tables remain usable via responsive cards or contained horizontal scrolling; browser softphone (Phase 8) includes a dedicated mobile-friendly layout.
   - Target **WCAG 2.2 AA**: keyboard navigation, focus-visible rings, ARIA labels, contrast compliance, and `prefers-reduced-motion` support.
   - Realtime updates stream incrementally without full-page reloads.

4. **Mandatory Frontend Quality Gate (Phase 2+).**
   Before any frontend module is marked complete, it must be verified across:
   - **Viewport widths:** `320px`, `375px`, `390px`, `768px`, `1024px`, `1280px`, `1440px`, `1920px`, and `2560px`
   - **Themes:** Light and Dark
   - **States:** Loading, Empty, Error/Disconnected, and Populated

## Consequences

- Phase 0 preserves the existing Next.js starter page untouched and does not jump ahead of Phase 1 telephony lab work.
- Phase 2 establishes the complete reusable design system and responsive shell once, eliminating inconsistent page-specific styling in Phases 3–11.
