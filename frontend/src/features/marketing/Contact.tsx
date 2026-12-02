import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { friendlyError, submitContact } from "@/api";
import PublicLayout from "@/components/layout/PublicLayout";
import { CheckCircleIcon, ShieldIcon } from "@/components/ui/Icons";

interface ContactProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

type TopicOption = "pro" | "team" | "support" | "security";

const TOPICS: { id: TopicOption; label: string }[] = [
  { id: "pro", label: "Upgrade to Pro (100 jobs/mo)" },
  { id: "team", label: "Team plan (Unlimited jobs)" },
  { id: "support", label: "Technical support & setup" },
  { id: "security", label: "Security & responsible disclosure" },
];

export default function Contact({
  theme,
  onToggleTheme,
  isLoggedIn,
}: ContactProps) {
  const [searchParams] = useSearchParams();
  const initialPlan = searchParams.get("plan");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [topic, setTopic] = useState<TopicOption>(
    initialPlan === "team" ? "team" : initialPlan === "pro" ? "pro" : "support",
  );
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialPlan === "team") setTopic("team");
    else if (initialPlan === "pro") setTopic("pro");
  }, [initialPlan]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !email.trim() || !message.trim()) {
      setError("Please fill in your name, email address, and message.");
      return;
    }
    setSubmitting(true);
    try {
      await submitContact({
        name: name.trim(),
        email: email.trim(),
        topic,
        message: message.trim(),
      });
      setSubmitted(true);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-16 sm:py-24">
        <div className="max-w-[1100px] mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 flex flex-col gap-5">
            <div>
              <p data-reveal className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
                Contact &amp; Support
              </p>
              <h1 className="text-[34px] sm:text-[42px] font-bold tracking-[-0.03em] leading-[1.1] text-[var(--ink-obsidian)] mt-2 mb-0">
                Get in touch with the AutoPR team.
              </h1>
              <p data-reveal className="text-[15px] text-[var(--ink-muted)] mt-3 mb-0 leading-relaxed">
                Questions about Pro/Team quotas, Docker sandbox setup, or custom OpenAI-compatible endpoints? Send a note below.
              </p>
            </div>

            <div className="bento-card p-5 flex flex-col gap-3 text-[13.5px]">
              <div className="flex items-start gap-2.5">
                <ShieldIcon size={17} className="text-[#16A34A] dark:text-[#5BE37D] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-[var(--ink-obsidian)] m-0">
                    Plan upgrades &amp; workspace quotas
                  </p>
                  <p className="text-[var(--ink-muted)] mt-1 mb-0">
                    Include your workspace email so we can enable Pro (100 jobs/mo) or Team (unlimited) limits on your account.
                  </p>
                </div>
              </div>
              <div className="pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between">
                <span className="text-[var(--ink-muted)]">Need self-serve setup help?</span>
                <Link to="/docs" className="font-semibold text-[var(--ink-obsidian)] no-underline hover:underline">
                  Read Docs →
                </Link>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bento-card p-6 sm:p-8">
            {submitted ? (
              <div className="py-6 flex flex-col items-start gap-4">
                <span className="w-11 h-11 rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-ink)] flex items-center justify-center">
                  <CheckCircleIcon size={22} />
                </span>
                <div>
                  <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                    Message received
                  </h2>
                  <p className="text-[14.5px] text-[var(--ink-muted)] mt-2 mb-0 leading-relaxed">
                    Thanks, {name}. Your request regarding{" "}
                    <strong className="text-[var(--ink-obsidian)]">
                      {TOPICS.find((t) => t.id === topic)?.label}
                    </strong>{" "}
                    has been noted for <strong className="text-[var(--ink-obsidian)]">{email}</strong>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSubmitted(false);
                    setMessage("");
                  }}
                  className="btn-pill mt-2"
                >
                  Send another message
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                {error && (
                  <div
                    role="alert"
                    className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium"
                  >
                    {error}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="contact-name"
                      className="block text-[12.5px] font-semibold text-[var(--ink-secondary)] mb-1.5"
                    >
                      Your name
                    </label>
                    <input
                      id="contact-name"
                      type="text"
                      className="input-field"
                      placeholder="Alex Rivera"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="contact-email"
                      className="block text-[12.5px] font-semibold text-[var(--ink-secondary)] mb-1.5"
                    >
                      Work email
                    </label>
                    <input
                      id="contact-email"
                      type="email"
                      className="input-field"
                      placeholder="alex@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="contact-topic"
                    className="block text-[12.5px] font-semibold text-[var(--ink-secondary)] mb-1.5"
                  >
                    Topic
                  </label>
                  <select
                    id="contact-topic"
                    className="input-field"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value as TopicOption)}
                  >
                    {TOPICS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="contact-message"
                    className="block text-[12.5px] font-semibold text-[var(--ink-secondary)] mb-1.5"
                  >
                    How can we help?
                  </label>
                  <textarea
                    id="contact-message"
                    rows={5}
                    className="input-field py-3 resize-y"
                    placeholder="Tell us about your repositories, expected monthly PR volume, or question..."
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-obsidian w-full py-3 mt-1"
                >
                  {submitting ? "Sending…" : "Send message"}
                </button>
              </form>
            )}
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
