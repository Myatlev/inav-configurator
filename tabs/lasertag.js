'use strict';

import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import { GUI, TABS } from './../js/gui';
import i18n from './../js/localization';
import interval from './../js/intervals';

TABS.lasertag = {};

TABS.lasertag.initialize = function (callback) {
    let pendingConfig = null;
    let lastStatusErr = null;
    let lastRxSignature = null;

    if (GUI.active_tab !== 'lasertag') {
        GUI.active_tab = 'lasertag';
    }

    import('./lasertag.html?raw').then(({ default: html }) => {
        GUI.load(html, () => {
            i18n.localize();
            bindControls();
            loadPlayerIdOnce();
            refreshStatus();
            interval.add('lasertag_status_poll', refreshStatus, 500, true);
            GUI.content_ready(callback);
        });
    });

    function bindControls() {
        $('#lasertag-save-reboot').on('click', function (e) {
            e.preventDefault();
            const config = readConfigFromInputs();
            writeConfigToInputs(config);
            pendingConfig = config;

            const payload = [
                config.playerId & 0xFF,
                config.respawnTimeoutS & 0xFF,
                (config.respawnTimeoutS >> 8) & 0xFF,
                config.fireRateRpm & 0xFF,
                (config.fireRateRpm >> 8) & 0xFF,
                config.hitInvulnerabilityMs & 0xFF,
                (config.hitInvulnerabilityMs >> 8) & 0xFF,
            ];

            MSP.promise(MSPCodes.MSP2_INAV_LASERTAG_SET_CONFIG, payload).then(() => {
                appendLog(
                    `SET_CONFIG -> player=${config.playerId} respawn=${config.respawnTimeoutS}s ` +
                    `rpm=${config.fireRateRpm} invuln=${config.hitInvulnerabilityMs}ms`
                );
                MSP.promise(MSPCodes.MSP_EEPROM_WRITE).then(() => {
                    GUI.log(i18n.getMessage('configurationEepromSaved'));
                    appendLog('EEPROM saved');
                    GUI.tab_switch_cleanup(function () {
                        MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
                            GUI.log(i18n.getMessage('deviceRebooting'));
                            GUI.handleReconnect($('.tab_lasertag a'));
                        });
                    });
                }).catch((err) => {
                    pendingConfig = null;
                    appendLog(`EEPROM save error: ${err?.message || err}`);
                });
            }).catch((err) => {
                pendingConfig = null;
                appendLog(`SET_CONFIG error: ${err?.message || err}`);
            });
        });

        $('#lasertag-send-ping').on('click', function (e) {
            e.preventDefault();
            MSP.promise(MSPCodes.MSP2_INAV_LASERTAG_COMMAND, [1]).then(() => {
                appendLog('PING command sent');
                refreshStatus();
            }).catch((err) => {
                appendLog(`PING error: ${err?.message || err}`);
            });
        });

        $('#lasertag-send-fire').on('click', function (e) {
            e.preventDefault();
            MSP.promise(MSPCodes.MSP2_INAV_LASERTAG_COMMAND, [2]).then(() => {
                appendLog('FIRE command sent');
                refreshStatus();
            }).catch((err) => {
                appendLog(`FIRE error: ${err?.message || err}`);
            });
        });

        $('#lasertag-clear-log').on('click', function (e) {
            e.preventDefault();
            $('#lasertag-response-log').val('');
            lastRxSignature = null;
        });
    }

    function decodeStatus(resp) {
        const data = resp.data;

        return {
            state: data.readU8(),
            configured: data.readU8(),
            portOpen: data.readU8(),
            readyReceived: data.readU8(),
            playerId: data.readU8(),
            deaths: data.readU16(),
            respawnTimeoutS: data.readU16(),
            respawnRemainingS: data.readU16(),
            fireRateRpm: data.readU16(),
            hitInvulnerabilityMs: data.readU16(),
            txSeq: data.readU8(),
            lastRxType: data.readU8(),
            lastDebugCode: data.readU8(),
            lastDebugValue: data.readU16(),
            lastHitShooterId: data.readU8(),
            txFrames: data.readU32(),
            rxFrames: data.readU32(),
            badFrames: data.readU32(),
        };
    }

    function loadPlayerIdOnce() {
        MSP.promise(MSPCodes.MSP2_INAV_LASERTAG_STATUS).then((resp) => {
            const status = decodeStatus(resp);
            writeConfigToInputs({
                playerId: status.playerId,
                respawnTimeoutS: clamp(status.respawnTimeoutS, 1, 120),
                fireRateRpm: clamp(status.fireRateRpm, 10, 600),
                hitInvulnerabilityMs: clamp(status.hitInvulnerabilityMs, 0, 5000),
            });
            appendLog(`CONFIG loaded: player=${status.playerId} rpm=${status.fireRateRpm}`);
        }).catch((err) => {
            appendLog(`CONFIG load error: ${err?.message || err}`);
        });
    }

    function refreshStatus() {
        MSP.promise(MSPCodes.MSP2_INAV_LASERTAG_STATUS).then((resp) => {
            const status = decodeStatus(resp);
            lastStatusErr = null;

            if (pendingConfig !== null &&
                status.playerId === pendingConfig.playerId &&
                status.respawnTimeoutS === pendingConfig.respawnTimeoutS &&
                status.fireRateRpm === pendingConfig.fireRateRpm &&
                status.hitInvulnerabilityMs === pendingConfig.hitInvulnerabilityMs) {
                writeConfigToInputs({
                    playerId: status.playerId,
                    respawnTimeoutS: clamp(status.respawnTimeoutS, 1, 120),
                    fireRateRpm: status.fireRateRpm,
                    hitInvulnerabilityMs: status.hitInvulnerabilityMs,
                });
                appendLog(`CONFIG confirmed: player=${status.playerId}`);
                pendingConfig = null;
            }

            $('#lasertag-st-state').text(status.state === 1 ? 'DESTROYED' : 'ALIVE');
            $('#lasertag-st-configured').text(status.configured ? 'yes' : 'no');
            $('#lasertag-st-port').text(status.portOpen ? 'yes' : 'no');
            $('#lasertag-st-ready').text(status.readyReceived ? 'yes' : 'no');
            $('#lasertag-st-player').text(status.playerId);
            $('#lasertag-st-deaths').text(status.deaths);
            $('#lasertag-st-respawn').text(`${status.respawnRemainingS}s`);
            $('#lasertag-st-invulnerability').text(`${status.hitInvulnerabilityMs}ms`);
            $('#lasertag-st-tx').text(status.txFrames);
            $('#lasertag-st-rx').text(status.rxFrames);
            $('#lasertag-st-bad').text(status.badFrames);
            $('#lasertag-st-hit').text(status.lastHitShooterId);

            const rxSig = `${status.rxFrames}|${status.lastRxType}|${status.lastDebugCode}|${status.lastDebugValue}|${status.lastHitShooterId}`;
            if (status.rxFrames > 0 && rxSig !== lastRxSignature) {
                lastRxSignature = rxSig;
                appendLog(
                    `RX type=0x${status.lastRxType.toString(16).padStart(2, '0')} ` +
                    `debug=${status.lastDebugCode}/${status.lastDebugValue} ` +
                    `hit_from=${status.lastHitShooterId} tx_seq=${status.txSeq}`
                );
            }
        }).catch((err) => {
            const msg = err?.message || String(err);
            if (lastStatusErr !== msg) {
                lastStatusErr = msg;
                appendLog(`STATUS error: ${msg}`);
            }
        });
    }

    function appendLog(line) {
        const now = new Date().toLocaleTimeString();
        const $log = $('#lasertag-response-log');
        const current = $log.val();
        const next = `${current}${current ? '\n' : ''}[${now}] ${line}`;
        const capped = next.split('\n').slice(-200).join('\n');
        $log.val(capped);
        $log.scrollTop($log[0].scrollHeight);
    }

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function readConfigFromInputs() {
        return {
            playerId: clamp(parseInt($('#lasertag-player-id').val(), 10) || 0, 0, 7),
            respawnTimeoutS: clamp(parseInt($('#lasertag-respawn-timeout').val(), 10) || 8, 1, 120),
            fireRateRpm: clamp(parseInt($('#lasertag-fire-rate').val(), 10) || 120, 10, 600),
            hitInvulnerabilityMs: clamp(parseInt($('#lasertag-hit-invulnerability').val(), 10) || 1000, 0, 5000),
        };
    }

    function writeConfigToInputs(config) {
        $('#lasertag-player-id').val(config.playerId);
        $('#lasertag-respawn-timeout').val(config.respawnTimeoutS);
        $('#lasertag-fire-rate').val(config.fireRateRpm);
        $('#lasertag-hit-invulnerability').val(config.hitInvulnerabilityMs);
    }
};

TABS.lasertag.cleanup = function (callback) {
    interval.remove('lasertag_status_poll');
    if (callback) {
        callback();
    }
};
