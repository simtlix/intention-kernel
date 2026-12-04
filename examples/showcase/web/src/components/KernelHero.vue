<!-- Public website artwork from docs/.vitepress/theme/components/KernelHome.vue and theme/custom.css. -->
<template>
  <div class="ik-hero__visual" role="img" aria-label="The kernel selects capabilities, interprets the request, executes the plan, and composes a response.">
    <div class="ik-orbit ik-orbit--one" />
    <div class="ik-orbit ik-orbit--two" />
    <div class="ik-kernel-mark">
      <img src="/brand/intention-kernel-symbol-dark.svg" alt="" />
      <small>authority boundary</small>
    </div>
    <div class="ik-signal ik-signal--input"><span>01</span> capabilities.selected</div>
    <div class="ik-signal ik-signal--plan"><span>02</span> intention.interpreted</div>
    <div class="ik-signal ik-signal--effect"><span>03</span> capability.completed</div>
    <div class="ik-signal ik-signal--output"><span>04</span> response.composed</div>
  </div>
</template>

<style scoped>
.ik-hero__visual {
  --ik-accent: #83f3c8;
  --ik-surface-raised: #121920;
  --ik-muted: #a8b7b4;
  --ik-subtle: #91a39c;
  --ik-line: rgba(156, 172, 170, 0.16);
  --ik-shadow: rgba(0, 0, 0, 0.16);
  --vp-c-brand-soft: rgba(32, 189, 140, 0.14);
  --vp-font-family-mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  position: relative;
  width: min(100%, 740px);
  height: clamp(300px, 48vh, 520px);
  flex: none;
  overflow: hidden;
  container-type: inline-size;
}

.ik-orbit {
  position: absolute;
  top: 50%;
  left: 50%;
  border: 1px solid color-mix(in srgb, var(--ik-accent) 25%, transparent);
  border-radius: 50%;
  transform: translate(-50%, -50%);
}

.ik-orbit--one {
  width: min(74%, 510px);
  aspect-ratio: 1;
  animation: ik-spin 24s linear infinite;
}

.ik-orbit--one::after,
.ik-orbit--two::after {
  position: absolute;
  top: 50%;
  right: -4px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ik-accent);
  box-shadow: 0 0 20px var(--ik-accent);
  content: "";
}

.ik-orbit--two {
  width: min(51%, 350px);
  aspect-ratio: 1;
  border-style: dashed;
  animation: ik-spin 18s linear infinite reverse;
}

.ik-kernel-mark {
  position: absolute;
  top: 50%;
  left: 50%;
  display: grid;
  width: 152px;
  height: 152px;
  place-content: center;
  border: 1px solid color-mix(in srgb, var(--ik-accent) 34%, transparent);
  border-radius: 38px;
  background: color-mix(in srgb, var(--ik-surface-raised) 92%, transparent);
  box-shadow: 0 0 90px color-mix(in srgb, var(--ik-accent) 14%, transparent), inset 0 0 36px var(--vp-c-brand-soft);
  text-align: center;
  transform: translate(-50%, -50%) rotate(45deg);
  backdrop-filter: blur(12px);
}

.ik-kernel-mark img,
.ik-kernel-mark small {
  transform: rotate(-45deg);
}

.ik-kernel-mark img {
  width: 94px;
  height: auto;
}


.ik-kernel-mark small {
  margin-top: 5px;
  color: var(--ik-subtle);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.ik-signal {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 190px;
  padding: 11px 14px;
  border: 1px solid var(--ik-line);
  border-radius: 8px;
  background: color-mix(in srgb, var(--ik-surface-raised) 94%, transparent);
  color: var(--ik-muted);
  font-family: var(--vp-font-family-mono);
  font-size: 10px;
  box-shadow: 0 15px 40px var(--ik-shadow);
  backdrop-filter: blur(10px);
  animation: ik-float 5s ease-in-out infinite;
}

.ik-signal span {
  color: var(--ik-accent);
}

.ik-signal--input { top: 21%; left: 7%; }
.ik-signal--plan { top: 30%; right: 7%; animation-delay: -1.2s; }
.ik-signal--effect { bottom: 25%; left: 8%; animation-delay: -2.6s; }
.ik-signal--output { right: 6%; bottom: 17%; animation-delay: -3.8s; }

@keyframes ik-spin {
  to { transform: translate(-50%, -50%) rotate(360deg); }
}

@keyframes ik-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-8px); }
}

@container (max-width: 600px) {
  .ik-signal { min-width: 0; padding: 8px 10px; gap: 6px; }
  .ik-signal--input { top: 12%; left: 3%; }
  .ik-signal--plan { top: 25%; right: 2%; }
  .ik-signal--effect { bottom: 24%; left: 2%; }
  .ik-signal--output { right: 3%; bottom: 10%; }
  .ik-kernel-mark { width: 112px; height: 112px; border-radius: 28px; }
  .ik-kernel-mark img { width: 72px; }
}

@media (prefers-reduced-motion: reduce) {
  .ik-orbit, .ik-signal { animation: none; }
}
</style>
