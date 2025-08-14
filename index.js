require('dotenv').config();
const { Client, GatewayIntentBits, ChannelType, PermissionsBitField, Collection, REST, Routes, SlashCommandBuilder } = require('discord.js');
const { joinVoiceChannel, VoiceConnectionStatus, entersState } = require('@discordjs/voice');
const express = require('express');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates
    ]
});

const TOKEN = process.env.DISCORD_TOKEN;
const GUILD_ID = process.env.GUILD_ID;
const AFK_CHANNEL_ID = process.env.AFK_CHANNEL_ID;
const CREATE_CHANNEL_NAME = "➕ Oda Oluştur";

// To keep track of user-created channels
const userChannels = new Collection();
let startTime;

client.once('ready', async () => {
    startTime = new Date();
    console.log(`Logged in as ${client.user.tag}!`);
    const guild = client.guilds.cache.get(GUILD_ID);
    if (!guild) {
        console.error(`Bot is not in the specified guild (ID: ${GUILD_ID}). Please check the GUILD_ID in your .env file and make sure the bot has been invited to the server.`);
        return process.exit(1);
    }

    // Check if the "Create Channel" voice channel exists, if not, create it.
    let createChannel = guild.channels.cache.find(c => c.name === CREATE_CHANNEL_NAME && c.type === ChannelType.GuildVoice);
    if (!createChannel) {
        try {
            createChannel = await guild.channels.create({
                name: CREATE_CHANNEL_NAME,
                type: ChannelType.GuildVoice,
                reason: 'Channel for creating private voice rooms',
            });
            console.log(`'${CREATE_CHANNEL_NAME}' channel created.`);
        } catch (error) {
            console.error(`Failed to create '${CREATE_CHANNEL_NAME}' channel:`, error);
            return process.exit(1);
        }
    }

    // Register slash commands
    const commands = [
        new SlashCommandBuilder().setName('uptime').setDescription('Shows how long the bot has been running.'),
    ].map(command => command.toJSON());

    const rest = new REST({ version: '10' }).setToken(TOKEN);

    try {
        console.log('Started refreshing application (/) commands.');
        await rest.put(
            Routes.applicationGuildCommands(client.user.id, GUILD_ID),
            { body: commands },
        );
        console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
        console.error(error);
    }

    // Join the AFK voice channel
    joinAfkChannel();
});

function joinAfkChannel() {
    const guild = client.guilds.cache.get(GUILD_ID);
    if (!guild) {
        console.log('Guild not found, cannot join AFK channel.');
        return;
    }
    const channel = guild.channels.cache.get(AFK_CHANNEL_ID);
    if (!channel || channel.type !== ChannelType.GuildVoice) {
        console.log('AFK channel not found or is not a voice channel.');
        return;
    }

    try {
        const connection = joinVoiceChannel({
            channelId: channel.id,
            guildId: guild.id,
            adapterCreator: guild.voiceAdapterCreator,
        });

        connection.on(VoiceConnectionStatus.Ready, () => {
            console.log(`Successfully connected to AFK channel: ${channel.name}`);
        });

        connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
                    entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
                ]);
                // Seems to be reconnecting to a new channel - ignore disconnect
            } catch (error) {
                // Seems to be a real disconnect which SHOULDN'T be happening, so we try to reconnect.
                console.log('Disconnected from AFK channel, attempting to reconnect...');
                setTimeout(() => joinAfkChannel(), 5000); // Reconnect after 5 seconds
            }
        });

    } catch (error) {
        console.error('Error joining AFK channel:', error);
    }
}

client.on('voiceStateUpdate', async (oldState, newState) => {
    const guild = oldState.guild || newState.guild;
    if (guild.id !== GUILD_ID) return;

    const member = newState.member || oldState.member;
    if (!member) return;

    const createChannel = guild.channels.cache.find(c => c.name === CREATE_CHANNEL_NAME && c.type === ChannelType.GuildVoice);
    if (!createChannel) {
        console.error(`'${CREATE_CHANNEL_NAME}' channel not found.`);
        return;
    }

    // User joins the "Create Channel"
    if (newState.channelId === createChannel.id) {
        try {
            const userChannel = await guild.channels.create({
                name: `${member.user.username}`,
                type: ChannelType.GuildVoice,
                parent: newState.channel.parent, // Same category as the create channel
                userLimit: 3,
                permissionOverwrites: [
                    {
                        id: member.id,
                        allow: [PermissionsBitField.Flags.ManageChannels, PermissionsBitField.Flags.ManageRoles, PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak, PermissionsBitField.Flags.UseVAD],
                    },
                    {
                        id: guild.roles.everyone,
                        allow: [PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.UseVAD], // Allow everyone to connect and use Voice Activity
                    },
                ],
            });

            await member.voice.setChannel(userChannel);
            userChannels.set(userChannel.id, member.id); // Track the channel
            console.log(`Created channel for ${member.user.username}`);

        } catch (error) {
            console.error('Error creating channel or moving member:', error);
        }
    }

    // User leaves a voice channel that was user-created and is now empty
    if (oldState.channel && userChannels.has(oldState.channel.id) && oldState.channel.members.size === 0) {
        const channelToDelete = oldState.channel;
        const channelName = channelToDelete.name; // Store name before deletion
        try {
            await channelToDelete.delete('Channel empty');
            userChannels.delete(channelToDelete.id); // Untrack the channel
            console.log(`Deleted empty channel: ${channelName}`);
        } catch (error) {
            console.error(`Error deleting channel ${channelName}:`, error);
        }
    }
});

client.on('interactionCreate', async interaction => {
    if (!interaction.isCommand()) return;

    const { commandName } = interaction;

    if (commandName === 'uptime') {
        const now = new Date();
        const duration = now - startTime;

        const seconds = Math.floor((duration / 1000) % 60);
        const minutes = Math.floor((duration / (1000 * 60)) % 60);
        const hours = Math.floor((duration / (1000 * 60 * 60)) % 24);
        const days = Math.floor(duration / (1000 * 60 * 60 * 24));

        await interaction.reply(`I have been running for **${days}** days, **${hours}** hours, **${minutes}** minutes, and **${seconds}** seconds.`);
    }
});

// Web server to keep the bot alive on services like Replit
const app = express();
const port = 3000;

app.get('/', (req, res) => {
  res.send('Bot is alive!');
});

app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
});

client.login(TOKEN);
