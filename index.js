
require("dotenv").config();

const {
    Client,
    Events,
    GatewayIntentBits,
    PermissionFlagsBits,
    Partials
} = require("discord.js");

// ==============================
// CONFIGURAÇÕES
// ==============================

const CONFIG = {
    token: process.env.DISCORD_TOKEN,
    channelId: process.env.CHANNEL_ID,
    chatId: "1578568548505362492",
    emojis: ["🤣", "😭", "💀", "🫵", "🦆"],
    color: 0x8B5CF6,
    warningCooldown: 60_000
};

const DELETE_MODE = process.argv.includes("--delete");
const PREVIEW_MODE = process.argv.includes("--preview");
const REACT_HISTORY_MODE = process.argv.includes("--react-history");

if (!CONFIG.token || !CONFIG.channelId) {
    console.error("Configure o arquivo .env!");
    process.exit(1);
}

if (DELETE_MODE && PREVIEW_MODE) {
    console.error("Escolha apenas --preview ou --delete.");
    process.exit(1);
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ],
    partials: [
        Partials.Message,
        Partials.Channel
    ]
});

const warnings = new Map();
const messageQueue = new Map();

const IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/bmp",
    "image/avif"
]);

// ==============================
// VERIFICAR IMAGEM
// ==============================

function isImage(attachment) {
    const type = (attachment.contentType || "")
        .toLowerCase()
        .split(";")[0]
        .trim();

    return (
        IMAGE_TYPES.has(type) &&
        attachment.width > 0 &&
        attachment.height > 0
    );
}

// Aceita imagens com ou sem texto.
// Bloqueia mensagens sem imagens.

function isValidMessage(message) {
    return (
        message.attachments.size > 0 &&
        message.attachments.every(isImage) &&
        message.stickers.size === 0
    );
}

// ==============================
// AVISAR MEMBRO POR DM
// ==============================

async function warnUser(user, channel) {
    const now = Date.now();
    const lastWarning = warnings.get(user.id) || 0;

    if (now - lastWarning < CONFIG.warningCooldown) {
        return;
    }

    warnings.set(user.id, now);

    const timer = setTimeout(() => {
        if (warnings.get(user.id) === now) {
            warnings.delete(user.id);
        }
    }, CONFIG.warningCooldown);

    timer.unref();

    try {
        const warning = await channel.send({
            content: `<@${user.id}>`,
            allowedMentions: {
                parse: [],
                users: [user.id]
            },
            embeds: [
                {
                    color: CONFIG.color,
                    title: "🦆 Mensagem removida",
                    description:
                        "Este canal é exclusivo para prints de kills.\n\n" +
                        "Você pode escrever uma legenda, mas precisa " +
                        "enviar uma imagem junto.\n\n" +
                        `Para conversar, utilize <#${CONFIG.chatId}>.`,
                    footer: {
                        text: "VX Community • Moderação automática"
                    }
                }
            ]
        });

        setTimeout(async () => {
            await warning.delete().catch(() => {});
        }, 5000);

    } catch (error) {
        console.error(`[AVISO] ${error.message}`);
    }
}

// ==============================
// REAGIR ÀS IMAGENS ANTIGAS
// ==============================

async function reactHistory(channel) {
    let before;
    let scanned = 0;
    let images = 0;
    let skipped = 0;

    console.log("\n[REAÇÕES] Analisando imagens antigas...");

    while (true) {
        const messages = await channel.messages.fetch({
            limit: 100,
            before,
            cache: false
        });

        if (messages.size === 0) break;

        before = messages.last().id;

        for (const message of messages.values()) {
            scanned++;

            if (!message.attachments.some(isImage)) {
                skipped++;
                continue;
            }

            await addReactions(message);

            images++;

            console.log(
                `[REAÇÕES] Foto processada: ${message.id}`
            );
        }

        console.log(
            `Analisadas: ${scanned} | ` +
            `Imagens processadas: ${images} | ` +
            `Ignoradas: ${skipped}`
        );
    }

    console.log("\n========== RESULTADO ==========");
    console.log(`Mensagens analisadas: ${scanned}`);
    console.log(`Publicações com imagens: ${images}`);
    console.log(`Mensagens ignoradas: ${skipped}`);
    console.log("Nenhuma mensagem foi excluída.");
}

// ==============================
// REAÇÕES AUTOMÁTICAS
// ==============================

async function addReactions(message) {
    for (const emoji of CONFIG.emojis) {
        try {
            const reaction = message.reactions.cache.get(emoji);

            if (reaction?.me) continue;

            await message.react(emoji);

        } catch (error) {
            if (error.code === 10008) break;

            console.error(
                `[REAÇÃO] ${emoji}: ${error.message}`
            );
        }
    }
}

// ==============================
// MODERAÇÃO DE MENSAGENS
// ==============================

async function moderate(message) {
    if (message.channelId !== CONFIG.channelId) return;

    try {
        if (message.partial) {
            message = await message.fetch();
        }

        // Evita conflitos com outros bots.
        if (message.author.bot || message.webhookId) {
            return;
        }

        if (isValidMessage(message)) {
            console.log(
                `[ACEITA] Imagem de ${message.author.username}`
            );

            await addReactions(message);
            return;
        }

        await message.delete();

        console.log(
            `[EXCLUÍDA] Mensagem de ${message.author.username}`
        );

        await warnUser(message.author, message.channel);

    } catch (error) {
        if (error.code !== 10008) {
            console.error(`[MODERAÇÃO] ${error.message}`);
        }
    }
}

// Processa eventos da mesma mensagem em ordem.

function enqueueMessage(message) {
    if (message.channelId !== CONFIG.channelId) return;

    const previous = messageQueue.get(message.id)
        || Promise.resolve();

    const task = previous
        .catch(() => {})
        .then(() => moderate(message))
        .finally(() => {
            if (messageQueue.get(message.id) === task) {
                messageQueue.delete(message.id);
            }
        });

    messageQueue.set(message.id, task);
}

// ==============================
// PROTEÇÃO DE MÍDIAS ANTIGAS
// ==============================

function hasMedia(message) {
    if (message.attachments.size > 0) return true;

    if (message.stickers.size > 0) return true;

    if (message.embeds.some(embed =>
        embed.image ||
        embed.thumbnail ||
        embed.video ||
        ["image", "video", "gifv"].includes(embed.type)
    )) {
        return true;
    }

    return /https?:\/\/[^\s<>]+\.(png|jpe?g|gif|webp|bmp|avif|svg)(?=[?#\s<>]|$)/i
        .test(message.content);
}

// ==============================
// LIMPEZA DO HISTÓRICO
// ==============================

async function cleanHistory(channel) {
    let before;
    let scanned = 0;
    let preserved = 0;
    let found = 0;
    let deleted = 0;
    let errors = 0;

    console.log("\nIniciando análise do histórico...");

    while (true) {
        const messages = await channel.messages.fetch({
            limit: 100,
            before,
            cache: false
        });

        if (messages.size === 0) break;

        before = messages.last().id;

        for (const message of messages.values()) {
            scanned++;

            if (
                hasMedia(message) ||
                !message.content.trim()
            ) {
                preserved++;
                continue;
            }

            found++;

            if (DELETE_MODE) {
                try {
                    await message.delete();
                    deleted++;

                } catch (error) {
                    errors++;

                    console.error(
                        `[LIMPEZA] ${message.id}: ${error.message}`
                    );
                }
            }
        }

        console.log(
            `Analisadas: ${scanned} | ` +
            `Preservadas: ${preserved} | ` +
            `Textos: ${found} | ` +
            `Excluídas: ${deleted}`
        );
    }

    console.log("\n========== RESULTADO ==========");
    console.log(`Analisadas: ${scanned}`);
    console.log(`Preservadas: ${preserved}`);
    console.log(`Textos encontrados: ${found}`);
    console.log(`Excluídas: ${deleted}`);
    console.log(`Erros: ${errors}`);
    console.log("===============================");

    if (PREVIEW_MODE) {
        console.log("Simulação concluída. Nada foi excluído.");
    }
}

// ==============================
// INICIALIZAÇÃO
// ==============================

client.once(Events.ClientReady, async () => {
    console.log("");
    console.log("======================================");
    console.log("          VX CHANNEL CLEANER");
    console.log("======================================");

    try {
        const channel = await client.channels.fetch(
            CONFIG.channelId
        );

        if (
            !channel ||
            !channel.guild ||
            !channel.isTextBased() ||
            !channel.messages
        ) {
            throw new Error("Canal inválido ou inacessível.");
        }

        const bot = await channel.guild.members.fetchMe();

        const permissions = [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ReadMessageHistory
        ];

        if (!PREVIEW_MODE) {
            permissions.push(
                PermissionFlagsBits.ManageMessages
            );
        }

        if (!PREVIEW_MODE && !DELETE_MODE) {
            permissions.push(
                PermissionFlagsBits.AddReactions
            );
        }

        if (!channel.permissionsFor(bot)?.has(permissions)) {
            throw new Error(
                "O bot não possui as permissões necessárias."
            );
        }

        console.log(`Bot: ${client.user.tag}`);
        console.log(`Servidor: ${channel.guild.name}`);
        console.log(`Canal: #${channel.name}`);
        console.log(`Emojis: ${CONFIG.emojis.join(" ")}`);
        console.log("======================================");

        if (REACT_HISTORY_MODE) {
            await reactHistory(channel);

            client.destroy();
            return;
        }

        if (DELETE_MODE || PREVIEW_MODE) {
            console.log(
                `Modo: ${DELETE_MODE ? "LIMPEZA" : "SIMULAÇÃO"}`
            );

            await cleanHistory(channel);

            client.destroy();
            return;
        }

        client.on(
            Events.MessageCreate,
            enqueueMessage
        );

        client.on(
            Events.MessageUpdate,
            (_, message) => enqueueMessage(message)
        );

        console.log("[ONLINE] Moderação automática ativa!");
        console.log("[ONLINE] Aguardando novas mensagens...");

    } catch (error) {
        console.error(`[ERRO] ${error.message}`);

        client.destroy();
        process.exitCode = 1;
    }
});

// ==============================
// ENCERRAMENTO
// ==============================

process.once("SIGINT", () => {
    console.log("\nEncerrando VX Channel Cleaner...");

    client.destroy();
    process.exit(0);
});

client.on(Events.Error, error => {
    console.error(`[DISCORD] ${error.message}`);
});

client.login(CONFIG.token).catch(error => {
    console.error(`[LOGIN] ${error.message}`);

    client.destroy();
    process.exitCode = 1;
});
