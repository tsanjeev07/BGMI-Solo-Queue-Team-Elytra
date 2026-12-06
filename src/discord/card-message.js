import { ComponentType as T, MessageFlags } from 'discord.js';

// Assemble the whole message at delivery, after handlers have added fields, files and controls.
export function cardMessage(input, edit = false) {
  const body = typeof input === 'string' ? { content: input } : input;
  const { embeds, components = [], content, flags = 0, ...delivery } = body;
  const embed = embeds?.[0]?.toJSON?.() ?? embeds?.[0];
  const blocks = [];
  const text = (value) => blocks.push({ type: T.TextDisplay, content: value });
  const divider = () => blocks.push({ type: T.Separator, divider: true, spacing: 1 });
  const heading = embed?.title;
  const description = embed?.description ?? content;
  text(
    [
      heading ? '-# ' + (embed.author?.name ?? 'Arena Circuit').toUpperCase() : '',
      heading ? '## ' + heading : '',
      description,
    ]
      .filter(Boolean)
      .join('\n') || 'Arena Circuit',
  );
  if (embed?.fields?.length) {
    divider();
    for (const f of embed.fields) text('**' + f.name + '**\n' + f.value);
  }
  if (embed?.image)
    blocks.push({
      type: T.MediaGallery,
      items: [
        { media: { url: embed.image.url }, description: heading ?? 'Arena Circuit screenshot' },
      ],
    });
  const time = embed?.timestamp && '<t:' + Math.floor(Date.parse(embed.timestamp) / 1000) + ':f>';
  if (embed?.footer || time) text('-# ' + [embed?.footer?.text, time].filter(Boolean).join(' • '));
  if (components.length) {
    divider();
    blocks.push(...components.map((c) => c.toJSON?.() ?? c));
  }
  return {
    ...delivery,
    ...(edit ? { content: null, embeds: [], attachments: delivery.attachments ?? [] } : {}),
    allowedMentions: delivery.allowedMentions ?? { parse: [], repliedUser: false },
    flags: flags | MessageFlags.IsComponentsV2,
    components: [{ type: T.Container, accent_color: embed?.color ?? 0x921d32, components: blocks }],
  };
}
