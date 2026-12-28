import { Component, createRef, useId, useRef, useState, type ReactNode } from 'react';
import { CheckIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useHub } from '@/hub';
import { canStart, isUp } from '@/lib/appView';
import { hold, holding } from '@/lib/heldStyle';
import { useHold } from '@/lib/hold';
import { choices, questionNotices, type Question } from '@/lib/shareQuestion';
import type { App, ShareKind } from '@/lib/types';
import { cn } from '@/lib/utils';

const SHEET = 'max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4';

const shift = (px: number) => ({ marginTop: [`${px}px`, `${px}px`] });

/** The options, kept where they are on screen when a listing changes what stands above them. */
// A class for `getSnapshotBeforeUpdate`, as HoldStill.
class Options extends Component<{ children: ReactNode }> {
  private box = createRef<HTMLDivElement>();
  private shifted = 0;
  private margin: Animation | null = null;

  private top = () => this.box.current!.getBoundingClientRect().top;
  getSnapshotBeforeUpdate(): number { return this.top(); }

  componentDidUpdate(_: unknown, __: unknown, was: number) {
    if (Math.abs(this.top() - was) < 1) return;
    const dialog = this.box.current!.closest('[role=dialog]')!;
    dialog.scrollTop += this.top() - was;
    const rest = this.top() - was;
    if (Math.abs(rest) < 1) return;
    // Not past the top of the screen.
    this.shifted -= Math.min(rest, Math.max(0, dialog.getBoundingClientRect().top));
    this.margin ??= holding(dialog as HTMLElement, shift(0));
    hold(this.margin, shift(this.shifted));
  }

  render() { return <div ref={this.box} className="flex flex-col gap-2">{this.props.children}</div>; }
}

function Asked({ app, question: { about, reason }, linked, onCancel }: { app: App; question: Question; linked: boolean; onCancel: () => void }) {
  const hub = useHub();
  const ids = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { apps, funnelPorts } = hub.data!;
  const now = about === 'now';
  const up = isUp(app.status);
  const project = apps.find((a) => a.project === app.project && !a.isWorktree)?.name ?? app.project;
  const notices = now ? questionNotices(app, project, reason) : [];
  // Held anew when a listing changes what it says: a tap on its way was meant for what stood there before.
  const tooSoon = useHold(JSON.stringify([app.id, about, up, notices]));

  const remember = async (mode: ShareKind | null) => {
    setSaving(true);
    try {
      await hub.setOpenVia(app.id, mode);
      hub.closeQuestion();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };
  const pick = (mode: ShareKind) => {
    if (!now) return void remember(mode);
    hub.closeQuestion();
    void hub.choose(app.id, mode, app.tunnel?.url ?? null);
  };
  return (
    <DialogContent
      className={SHEET}
      onOpenAutoFocus={(e) => { e.preventDefault(); title.current!.focus(); }}
      // The second tap of the double tap that brought this up.
      onPointerDownOutside={(e) => { if (tooSoon({ nativeEvent: e.detail.originalEvent })) e.preventDefault(); }}
    >
      <DialogTitle ref={title} tabIndex={-1} className="pr-6 leading-snug outline-none">
        {now ? `This device can't reach ${app.name} directly` : `How should ${app.name} open on other devices?`}
      </DialogTitle>
      <DialogDescription>
        {now
          ? `Choose how to share it. code-hub ${up ? 'makes' : 'starts it and makes'} the link, and then you can open it here. It does the same next time without asking.`
          : 'For devices that can\'t reach it directly. code-hub shares it this way when you start or open it there.'}
      </DialogDescription>
      {notices.map((n) => <Alert key={n} variant="warning"><AlertDescription>{n}</AlertDescription></Alert>)}
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <Options>
        {choices(app.here.ways, about, funnelPorts, app.id).map(({ mode, title: name, text, problem }) => {
          const off = saving || !!problem;
          const set = !now && app.here.openVia?.mode === mode;
          return (
            <Button
              key={mode}
              variant="outline"
              className="h-auto min-h-11 w-full shrink flex-col items-start gap-0.5 px-3.5 py-2.5 text-left whitespace-normal aria-disabled:cursor-default aria-disabled:opacity-60 aria-pressed:border-2 aria-pressed:border-foreground"
              aria-disabled={off || undefined}
              aria-labelledby={`${ids}-${mode}`}
              aria-describedby={`${ids}-${mode}-about`}
              aria-pressed={now ? undefined : set}
              onClick={(e) => { if (!off && !tooSoon(e)) pick(mode); }}
            >
              {set && <span aria-hidden className="flex items-center gap-1 text-[13px] font-semibold"><CheckIcon />Set now</span>}
              <span id={`${ids}-${mode}`} className="font-semibold">{name}</span>
              <span id={`${ids}-${mode}-about`} className={cn('text-[13px] font-normal text-muted-foreground', problem && 'text-foreground')}>{problem ?? text}</span>
            </Button>
          );
        })}
      </Options>
      <p className="text-[13px] text-muted-foreground">
        Open signs you in. Anyone else needs the shared link or the login, both under Share on the app's page. It stays shared until you stop it, stop sharing or code-hub restarts. Its worktrees use the same choice.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {now && !up && canStart(app) && !linked && (
          <Button variant="ghost" className="h-11" onClick={(e) => { if (!tooSoon(e)) { hub.closeQuestion(); void hub.start(app.id); } }}>Start without sharing</Button>
        )}
        {!now && app.here.openVia && (
          <Button variant="ghost" className="h-11" aria-disabled={saving || undefined} onClick={(e) => { if (!saving && !tooSoon(e)) void remember(null); }}>Ask the next time</Button>
        )}
        <Button variant="outline" className="h-11" onClick={(e) => { if (!tooSoon(e)) onCancel(); }}>Cancel</Button>
      </div>
    </DialogContent>
  );
}

/** How to share an app that this device can't reach, or how other devices open its project. `linked`: a direct link's app, whose page a cancel leaves. */
export function ShareQuestion({ linked, onCancel }: { linked: string | null; onCancel: () => void }) {
  const hub = useHub();
  const { question } = hub;
  const app = question && hub.data?.apps.find((a) => a.id === question.id);
  const cancel = () => {
    hub.closeQuestion();
    if (linked) onCancel();
  };
  return (
    <Dialog open={!!app} onOpenChange={(open) => { if (!open) cancel(); }}>
      {/* Gone at once, as Stop's: the button it came from is about to change. */}
      {app && <Asked key={`${app.id} ${question.about}`} app={app} question={question} linked={!!linked} onCancel={cancel} />}
    </Dialog>
  );
}
