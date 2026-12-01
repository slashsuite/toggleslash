# frozen_string_literal: true

module Toggleslash
  # Environment overrides (contract 15): a `TGL_FLAG_<NAME>` variable pins one flag's value in this process,
  # whatever the ruleset says. The environment is read once, when the client is made.
  module Overrides
    PREFIX = "TGL_FLAG_"
    MESSAGE = "toggleslash: environment overrides set: "

    module_function

    # The variable that overrides `flag_key`: the prefix, then per UTF-16 code unit of the key a-z uppercased,
    # A-Z and 0-9 kept and anything else an underscore. A character outside the BMP is two units, so two.
    def name(flag_key)
      out = +PREFIX
      Text.units(Text.utf8(flag_key)).each do |unit|
        out << if unit.between?(97, 122)
                 (unit - 32).chr
               elsif unit.between?(65, 90) || unit.between?(48, 57)
                 unit.chr
               else
                 "_"
               end
      end
      out
    end

    # The value a variable sets: its text as JSON, or the text itself when it is not JSON. A leading U+FEFF is
    # not JSON (the shared parser would skip it), so that text is a string too.
    def parse(text)
      raise ArgumentError, "BOM" if text.start_with?("\u{FEFF}")

      Eval::Loader.deep_freeze(Json.parse(text))
    rescue StandardError
      text.frozen? ? text : text.dup.freeze
    end

    # The overrides in `env` (a Hash of names to values): every String variable whose name is the prefix and
    # more, by name.
    def read(env)
      out = {}
      env.each do |name, text|
        next unless name.is_a?(String) && text.is_a?(String)
        next unless name.start_with?(PREFIX) && name.length > PREFIX.length

        out[name] = parse(text)
      end
      out.freeze
    end

    # Reads the overrides once: nothing when `enabled` is false, else `env` or the process environment.
    # When there are any, one warning names the variables (never a value); whatever it raises is ignored.
    def start(enabled, env, on_warning)
      return {}.freeze unless enabled

      overrides = begin
        read(env.is_a?(Hash) ? env : ENV.to_h)
      rescue StandardError
        {}.freeze
      end
      return overrides if overrides.empty?

      message = MESSAGE + overrides.keys.sort.join(", ")
      begin
        on_warning.respond_to?(:call) ? on_warning.call(message) : $stderr.write("#{message}\n")
      rescue StandardError, ScriptError
        nil
      end
      overrides
    end

    # The index of the first variation of a ready flag equal to `value`, or nil.
    def index_of(ruleset, flag_key, value)
      entry = ruleset&.flags&.[](flag_key)
      return nil if entry.nil? || entry.status != "ready" || entry.flag.nil?

      # Ruby's `==` is JSON equality: numbers by value, arrays in order, objects by member, and `true != 1`.
      entry.flag.variations.index { |variation| variation == value }
    end
  end
end
