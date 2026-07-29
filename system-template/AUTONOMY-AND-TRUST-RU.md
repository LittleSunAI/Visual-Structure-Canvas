# Автономность и доверие

Codex может самостоятельно исследовать, планировать, реализовывать, проверять и
исправлять в пределах locked TASK. Он не может самовольно расширять scope,
менять locked requirements, снижать обязательную проверку, принимать critical
risk, удалять продукт или выдавать stale evidence за новое.

Review roles работают read-only. Defer/waive требуют явного решения пользователя
и запрещены для critical/non-waivable criteria и required project checks.
Деструктивная миграция требует verified backup и точного plan digest.

Фактическое доверие создают hashes, receipts, real screenshots, redacted full
logs и independent final verifier, а не уверенный текст модели.

