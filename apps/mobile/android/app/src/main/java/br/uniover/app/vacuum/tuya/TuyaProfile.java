package br.uniover.app.vacuum.tuya;

// The numbers and the values of the data points were taken from the profile that tuya-local 2026.12.0 has for this product
// (https://github.com/make-all/tuya-local, commit c7c6c4a325b553390f1c20672b99c6d0833eee1d); see also
// assets-third-party/tuya-local. Its notice:
//
// Copyright 2018 Nik Rolls, 2026 Jason Rumney, 2022-2026 other contributors as listed in ACKNOWLEDGEMENTS.md
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import br.uniover.app.tv.core.TvError;
import br.uniover.app.vacuum.Control;
import br.uniover.app.vacuum.Control.Option;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.json.JSONObject;

/**
 * What one product does with each data point. The same number starts one product and pauses another, so there is no profile by
 * default, and only a profile turns a control into numbers.
 */
record TuyaProfile(String name, List<Entry> entries) {

    /** A value of the robot and the word of the site for it. */
    record Word(Object raw, String id, String label) {}

    /**
     * {@code point}: the number that is read; {@code null} in an action. {@code sends}: the points of each value that the page
     * may give, {@link #DONE} in an action; empty in what is only read.
     */
    record Entry(
        String id,
        String kind,
        String place,
        String label,
        String unit,
        String point,
        List<Word> words,
        Map<Object, Map<String, Object>> sends
    ) {}

    /** The value of an action. */
    static final Object DONE = new Object();
    private static final Word OTHER_ERROR = new Word(null, "other", "Outro erro");

    static final Map<String, TuyaProfile> BY_PRODUCT = Map.of(
        "kljjvealoaepeysi",
        new TuyaProfile(
            "Smart 700",
            List.of(
                new Entry(
                    "cleaning",
                    Control.SWITCH,
                    "main",
                    "Limpar",
                    null,
                    "1",
                    List.of(),
                    Map.of(true, Map.of("1", true, "2", false), false, Map.of("1", false, "2", true))
                ),
                action("dock", "Voltar à Base", "4", "chargego"),
                info(
                    "state",
                    "main",
                    "Estado",
                    null,
                    "5",
                    new Word("standby", "standby", "Parado"),
                    new Word("cleaning", "cleaning", "Limpando"),
                    new Word("smart", "cleaning", "Limpando"),
                    new Word("smart_clean", "cleaning", "Limpando"),
                    new Word("zone_clean", "cleaning", "Limpando"),
                    new Word("part_clean", "cleaning", "Limpando"),
                    new Word("select_room", "rooms", "Limpando Cômodos"),
                    new Word("wall_follow", "edges", "Limpando os Cantos"),
                    new Word("paused", "paused", "Em Pausa"),
                    new Word("goto_charge", "returning", "Voltando à Base"),
                    new Word("charging", "charging", "Carregando"),
                    new Word("charge_done", "charged", "Carregado"),
                    new Word("sleep", "sleeping", "Dormindo"),
                    new Word("goto_pos", "going", "Indo ao Ponto"),
                    new Word("pos_arrived", "arrived", "No Ponto"),
                    new Word("pos_unarrive", "lost", "Não Achou o Ponto"),
                    new Word("direction_control", "manual", "Guiado à Mão")
                ),
                info("battery", "main", "Bateria", "%", "8"),
                action("locate", "Achar o Robô", "11", true),
                choice(
                    "suction",
                    "Sucção",
                    "9",
                    new Word("turnoff", "off", "Desligada"),
                    new Word("gentle", "low", "Baixa"),
                    new Word("normal", "medium", "Média"),
                    new Word("strong", "high", "Alta")
                ),
                choice(
                    "water",
                    "Água",
                    "10",
                    new Word("closed", "off", "Desligada"),
                    new Word("low", "low", "Pouca"),
                    new Word("middle", "medium", "Média"),
                    new Word("high", "high", "Muita")
                ),
                info(
                    "error",
                    "main",
                    "Erro",
                    null,
                    "28",
                    new Word(0, "none", "Nenhum"),
                    new Word(1 << 1, "leftWheelUp", "Roda Esquerda no Ar"),
                    new Word(1 << 2, "mainBrush", "Escova Principal Presa"),
                    new Word(1 << 3, "rightWheelUp", "Roda Direita no Ar"),
                    new Word(1 << 4, "leftWheel", "Roda Esquerda Presa"),
                    new Word(1 << 5, "rightWheel", "Roda Direita Presa"),
                    new Word(1 << 6, "cliff", "Perto de um Degrau"),
                    new Word(1 << 7, "sideBrush", "Escova Lateral Presa"),
                    new Word(1 << 9, "bumper", "Para-choque Preso"),
                    new Word(1 << 10, "dustBox", "Reservatório de Pó"),
                    new Word(1 << 12, "groundSensor", "Sensor do Chão"),
                    new Word(1 << 15, "motor", "Motor da Sucção Preso"),
                    new Word(1 << 16, "current", "Corrente Alta"),
                    new Word(1 << 17, "chargePort", "Entrada de Carga Fechada"),
                    OTHER_ERROR
                ),
                info("minutes", "info", "Tempo de Limpeza", "min", "6"),
                info("area", "info", "Área Limpa", "m²", "7")
            )
        )
    );

    private static Entry action(String id, String label, String point, Object raw) {
        return new Entry(id, Control.ACTION, "main", label, null, null, List.of(), Map.of(DONE, Map.of(point, raw)));
    }

    private static Entry info(String id, String place, String label, String unit, String point, Word... words) {
        return new Entry(id, Control.INFO, place, label, unit, point, List.of(words), Map.of());
    }

    private static Entry choice(String id, String label, String point, Word... words) {
        Map<Object, Map<String, Object>> sends = new HashMap<>();
        for (Word word : words) {
            sends.put(word.id(), Map.of(point, word.raw()));
        }
        return new Entry(id, Control.CHOICE, "comfort", label, null, point, List.of(words), sends);
    }

    /** {@code null}: nobody knows what the numbers of this product do. */
    static TuyaProfile of(String product) {
        return product == null ? null : BY_PRODUCT.get(product);
    }

    // --- what is sent -------------------------------------------------------------------------------

    /** The points of a command. {@code value}: {@code null} in an action. */
    Map<String, Object> points(String control, Object value) throws TvError {
        for (Entry entry : entries) {
            if (entry.id().equals(control) && !entry.sends().isEmpty()) {
                Map<String, Object> points = entry.sends().get(value == null ? DONE : value);
                if (points == null) {
                    throw new TvError(TvError.INVALID);
                }
                return points;
            }
        }
        throw new TvError(TvError.UNSUPPORTED);
    }

    // --- what is read -------------------------------------------------------------------------------

    List<Control> controls(JSONObject points) {
        List<Control> controls = new ArrayList<>();
        for (Entry entry : entries) {
            // Not Stream.toList(), which needs Android 14.
            List<Option> options = Collections.unmodifiableList(
                entry.words().stream().map(word -> new Option(word.id(), word.label())).distinct().collect(Collectors.toList())
            );
            Object value = value(entry, points);
            controls.add(new Control(entry.id(), entry.kind(), entry.place(), entry.label(), value, options, entry.unit()));
        }
        return controls;
    }

    /** {@code null}: the robot does not tell it, or says what the profile does not have. */
    private static Object value(Entry entry, JSONObject points) {
        Object raw = entry.point() == null ? null : points.opt(entry.point());
        if (entry.kind().equals(Control.SWITCH)) {
            return raw instanceof Boolean ? isOn(entry.sends().get(true), points) : null;
        }
        if (entry.words().contains(OTHER_ERROR)) {
            return raw instanceof Integer bits ? error(entry.words(), bits) : null;
        }
        if (entry.words().isEmpty()) {
            return raw instanceof Integer number && number >= 0 ? number : null;
        }
        return entry.words().stream().filter(word -> word.raw().equals(raw)).map(Word::id).findFirst().orElse(null);
    }

    /** Every point is as the command would leave it. One that the robot does not tell says nothing. */
    private static boolean isOn(Map<String, Object> on, JSONObject points) {
        return on.entrySet().stream().allMatch(point -> point.getValue().equals(points.opt(point.getKey())) || !points.has(point.getKey()));
    }

    /** The first one of the list, when there are more. */
    private static String error(List<Word> words, int bits) {
        for (Word word : words) {
            if (word.raw() instanceof Integer bit && (bit == 0 ? bits == 0 : (bits & bit) != 0)) {
                return word.id();
            }
        }
        return OTHER_ERROR.id();
    }
}
