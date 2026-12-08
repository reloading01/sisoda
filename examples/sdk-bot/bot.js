import { createBot, Intent, optionValues } from '@sisoda/sdk';

const origin = (process.env.SISODA_URL ?? '').replace(/\/+$/, '');
const token = process.env.SISODA_BOT_TOKEN;
if (!origin || !token) {
  console.error('SISODA_URL ve SISODA_BOT_TOKEN ortam değişkenlerini ayarla.');
  process.exit(1);
}

// Only what this bot uses: no member, presence or message content events.
const intents = Intent.SERVERS | Intent.SERVER_MESSAGE_REACTIONS;

const bot = createBot({
  origin,
  token,
  intents,
  ready: ({ user, serverIds, recovered }) =>
    console.log(recovered ? 'Kaçırılan olaylar alındı.' : `${user.username} olarak bağlandı, ${serverIds.length} sunucu.`),
  interaction: async (interaction, replies) => {
    const { command, component, modal } = interaction;
    const english = interaction.locale === 'en';

    if (command?.name === 'zar') {
      const { yuz = 6 } = optionValues(interaction);
      const roll = 1 + Math.floor(Math.random() * Number(yuz));
      return replies.reply({
        content: english ? `You rolled **${roll}**.` : `Zar **${roll}** geldi.`,
        components: [{ components: [{ type: 'button', style: 'secondary', label: english ? 'Roll again' : 'Tekrar at', customId: `zar:${yuz}` }] }],
      });
    }
    if (component?.customId.startsWith('zar:')) {
      const sides = Number(component.customId.slice(4));
      return replies.update({ content: `Zar **${1 + Math.floor(Math.random() * sides)}** geldi.` });
    }

    if (command?.type === 'user' && command.target?.user) {
      const { user } = command.target;
      return replies.reply({ content: `**${user.nickname ?? user.displayName ?? user.username}** · \`${user.id}\``, ephemeral: true });
    }

    if (command?.type === 'message' && command.target?.message) {
      return replies.showModal({
        customId: `not:${command.target.message.id}`,
        title: english ? 'Add a note' : 'Not ekle',
        fields: [
          { type: 'text', content: `> ${command.target.message.content.slice(0, 200) || '…'}` },
          { customId: 'not', label: english ? 'Your note' : 'Notun', style: 'paragraph', maxLength: 500 },
          {
            type: 'select',
            customId: 'onem',
            label: english ? 'Priority' : 'Önem',
            options: [
              { label: english ? 'Low' : 'Düşük', value: 'dusuk', default: true },
              { label: english ? 'High' : 'Yüksek', value: 'yuksek' },
            ],
          },
        ],
      });
    }
    if (modal?.customId.startsWith('not:')) {
      const note = modal.fields.find((f) => f.customId === 'not')?.value ?? '';
      const priority = modal.fields.find((f) => f.customId === 'onem')?.values?.[0] ?? 'dusuk';
      return replies.reply({ content: `${priority === 'yuksek' ? '❗' : '📝'} ${note}`, allowedMentions: { parse: [] } });
    }
    return undefined;
  },
});

await bot.commands.set([
  {
    name: 'zar',
    nameLocalizations: { en: 'dice' },
    description: 'Zar atar',
    descriptionLocalizations: { en: 'Rolls a die' },
    options: [{ name: 'yuz', description: 'Kaç yüzlü', descriptionLocalizations: { en: 'How many sides' }, type: 'integer', minValue: 2, maxValue: 100 }],
  },
  { type: 'user', name: 'Kimliği göster', nameLocalizations: { en: 'Show ID' } },
  { type: 'message', name: 'Not ekle', nameLocalizations: { en: 'Add note' } },
]);
console.log('Komutlar kaydedildi.');
