package com.github.madangryscientist.toggleslash.sdks.java;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Environment overrides (contract 15): a {@code TGL_FLAG_<NAME>} variable pins one flag's value in
 * this process, whatever the ruleset says. The environment is read once, when the client is made.
 */
final class Overrides {
  static final String PREFIX = "TGL_FLAG_";
  static final String MESSAGE = "toggleslash: environment overrides set: ";

  private Overrides() {}

  /**
   * The variable that overrides a flag: the prefix, then per UTF-16 code unit of the key a-z
   * uppercased, A-Z and 0-9 kept and anything else an underscore. A character outside the BMP is
   * two units, so two underscores.
   */
  static String name(String flagKey) {
    StringBuilder out = new StringBuilder(PREFIX.length() + flagKey.length()).append(PREFIX);
    for (int i = 0; i < flagKey.length(); i++) {
      char unit = flagKey.charAt(i);
      if (unit >= 'a' && unit <= 'z') {
        out.append((char) (unit - 'a' + 'A'));
      } else if (unit >= 'A' && unit <= 'Z' || unit >= '0' && unit <= '9') {
        out.append(unit);
      } else {
        out.append('_');
      }
    }
    return out.toString();
  }

  /** The value a variable sets: its text as JSON, or the text itself when it is not JSON. */
  static Object parse(String text) {
    try {
      return Json.parse(text);
    } catch (JsonException | RuntimeException e) {
      return text;
    }
  }

  /** Every variable whose name is the prefix and more, parsed, by name. */
  static Map<String, Object> read(Map<String, String> env) {
    Map<String, Object> out = new HashMap<>();
    for (Map.Entry<String, String> entry : env.entrySet()) {
      String name = entry.getKey();
      if (name != null
          && entry.getValue() != null
          && name.length() > PREFIX.length()
          && name.startsWith(PREFIX)) {
        out.put(name, parse(entry.getValue()));
      }
    }
    return out;
  }

  /**
   * Reads the overrides once: none when they are off, else from the {@code env} option or the
   * process environment. When there are any, one warning names the variables, never a value;
   * whatever it throws is ignored.
   */
  static Map<String, Object> start(Options options) {
    if (Boolean.FALSE.equals(options.overrides())) {
      return Map.of();
    }
    Map<String, Object> overrides;
    try {
      overrides = read(options.env() == null ? System.getenv() : options.env());
    } catch (RuntimeException e) {
      return Map.of();
    }
    if (overrides.isEmpty()) {
      return Map.of();
    }
    List<String> names = new ArrayList<>(overrides.keySet());
    Collections.sort(names);
    warn(MESSAGE + String.join(", ", names), options.onWarning());
    return Collections.unmodifiableMap(overrides);
  }

  private static void warn(String message, Consumer<String> onWarning) {
    try {
      if (onWarning == null) {
        System.err.println(message);
      } else {
        onWarning.accept(message);
      }
    } catch (Throwable e) {
      // contract 15: whatever the warning throws is ignored
    }
  }
}
