// The game keeps its books in dollars. Players in India see and type rupees, converted at one
// fixed rate that the server sends. The currency follows the device's time zone, which needs no
// permission and tells nobody where the player is, and can be changed by hand.
const Currency = (() => {
  const CURRENCIES = { USD: { sign: '$', locale: 'en-US' }, INR: { sign: '₹', locale: 'en-IN' } };
  const guess = () => {
    try {
      const saved = localStorage.getItem('currency');
      if (CURRENCIES[saved]) return saved;
    } catch { /* Storage is blocked: go by the time zone */ }
    return ['Asia/Kolkata', 'Asia/Calcutta'].includes(Intl.DateTimeFormat().resolvedOptions().timeZone) ? 'INR' : 'USD';
  };

  const state = Vue.reactive({ code: guess(), usdInr: 93.5 });
  const rate = () => (state.code === 'INR' ? state.usdInr : 1);
  const cents = (value) => Math.round(value * 100) / 100;

  const choose = (code) => {
    state.code = code;
    try { localStorage.setItem('currency', code); } catch { /* Chosen for this visit only */ }
  };

  const format = (n, { sign, locale }) => {
    const text = Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 && text !== '0.00' ? '−' : '') + sign + text;
  };
  // An amount of game money, given in dollars
  const money = (value) => format((Number(value) || 0) * rate(), CURRENCIES[state.code]);
  // Real money paid in the shop, which is charged in dollars and so is not converted
  const realMoney = (value) => (state.code === 'INR' ? 'US' : '') + format(Number(value) || 0, CURRENCIES.USD);
  const shown = (dollars) => cents(dollars * rate());
  const taken = (amount) => cents(amount / rate());
  // Dollar amounts inside a message from the server
  const localize = (text) => String(text ?? '').replace(/\$(\d[\d,]*(?:\.\d+)?)/g, (_, n) => money(n.replace(/,/g, '')));

  // A box for typing money: shows the player's currency and holds dollars
  const MoneyInput = {
    props: { modelValue: [Number, String], min: Number },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      const text = Vue.ref('');
      let typed;
      Vue.watch(() => [props.modelValue, rate()], ([value, now], before) => {
        // What the player is typing is left alone
        if (value === typed && now === before?.[1]) return;
        text.value = value > 0 ? String(shown(value)) : '';
      }, { immediate: true });
      return () => Vue.h('input', {
        type: 'number', inputmode: 'decimal', step: '0.01', min: props.min ? shown(props.min) : 0,
        value: text.value,
        onInput: (event) => {
          text.value = event.target.value;
          typed = Number(text.value) > 0 ? taken(Number(text.value)) : null;
          emit('update:modelValue', typed);
        }
      });
    }
  };

  return { state, choose, money, realMoney, shown, localize, MoneyInput };
})();
