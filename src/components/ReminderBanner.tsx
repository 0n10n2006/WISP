import { toWispError } from "../services/errors";
import { host } from "../services/host";
import { useDueReminders } from "../state/assist";
import { toast } from "../state/toast";
import { Icon } from "./Icon";

export function ReminderBanner() {
  const { due, dismiss } = useDueReminders();
  if (!due.length) return null;
  return (
    <div className="reminders-due">
      {due.map((t) => (
        <div key={t.id} className="banner banner-reminder" role="alert">
          <span className="banner-icon">
            <Icon name="bell" size={18} />
          </span>
          <div className="banner-body">
            <span className="banner-eyebrow">Reminder</span>
            <strong>{t.title}</strong>
            {t.notes && <p>{t.notes}</p>}
            <div className="banner-actions">
              <button
                className="btn btn-small"
                // The banner goes once it worked; if not, it stays and says so.
                // A repeating one has already moved to its next time: Done
                // means done for now, not the end of the series.
                onClick={() =>
                  t.repeat !== "none"
                    ? (dismiss(t.id), toast("Done for now", "success"))
                    : void host()
                        .taskComplete(t.id, true)
                        .then(() => {
                          dismiss(t.id);
                          toast("Marked done", "success");
                        })
                        .catch((e) => toast(toWispError(e).message, "warning"))
                }
              >
                <Icon name="check" size={14} /> Done
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() =>
                  void host()
                    .taskSnooze(t.id, new Date(Date.now() + 10 * 60_000).toISOString())
                    .then(() => {
                      dismiss(t.id);
                      toast("Snoozed for 10 minutes");
                    })
                    .catch((e) => toast(toWispError(e).message, "warning"))
                }
              >
                Snooze 10 min
              </button>
            </div>
          </div>
          <button
            className="icon-btn banner-close"
            onClick={() => dismiss(t.id)}
            aria-label="Dismiss reminder"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
