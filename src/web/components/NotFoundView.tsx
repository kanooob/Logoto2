import { ArrowLeft, BookOpen, LayoutDashboard } from 'lucide-react';
import type { DocSectionId, PageRoute, WebLocale } from '../types';

interface NotFoundViewProps {
  locale: WebLocale;
  onNavigate: (route: PageRoute, hash?: string, docSection?: DocSectionId) => void;
}

export function NotFoundView({ locale, onNavigate }: NotFoundViewProps) {
  const isFr = locale === 'fr';

  return (
    <main className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-16 sm:py-24 flex items-center animate-fade-in-up">
      <div className="max-w-xl space-y-6">
        <p className="font-mono text-sm font-semibold text-[#a3ab72] tabular-nums">
          {isFr ? 'Erreur 404' : 'Error 404'}
        </p>
        <h1
          className="font-display font-extrabold text-[#F2F3F5] leading-tight tracking-tight"
          style={{ fontSize: 'clamp(2rem, 4vw, 3rem)' }}
        >
          {isFr ? 'Page introuvable' : 'Page not found'}
        </h1>
        <p className="text-base sm:text-lg text-[#b9bbbe] leading-relaxed">
          {isFr
            ? "L'adresse que vous avez demandée n'existe pas ou a été déplacée. Retournez à l'accueil ou explorez la documentation."
            : 'The address you requested does not exist or has been moved. Return to the home page or browse the documentation.'}
        </p>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-2">
          <a
            href={`/${locale}`}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('home');
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-[#F2F3F5] font-bold text-sm sm:text-base transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>{isFr ? "Retour à l'accueil" : 'Back to Home'}</span>
          </a>

          <a
            href={`/${locale}/docs`}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('docs', undefined, 'setup');
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 py-3 rounded-lg bg-[#2b2d31] hover:bg-[#313338] border border-white/12 text-[#F2F3F5] font-semibold text-sm sm:text-base transition-colors whitespace-nowrap"
          >
            <BookOpen className="w-4 h-4 text-[#a3ab72]" aria-hidden="true" />
            <span>{isFr ? 'Documentation' : 'Documentation'}</span>
          </a>

          <a
            href={`/${locale}/dashboard`}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('dashboard');
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-3 text-sm font-semibold text-[#a3ab72] hover:text-[#F2F3F5] transition-colors whitespace-nowrap"
          >
            <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
            <span>Dashboard</span>
          </a>
        </div>
      </div>
    </main>
  );
}
