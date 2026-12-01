package toggleslash

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"github.com/slashsuite/toggleslash/sdks/go/jsonval"
)

// Environment overrides (docs/sdk-contract.md section 15): a TGL_FLAG_<NAME>
// variable pins one flag's value in this process, whatever the ruleset says.
// The environment is read once, in New.

const (
	overridePrefix  = "TGL_FLAG_"
	overrideMessage = "toggleslash: environment overrides set: "
)

// overrideName is the variable that overrides flagKey: the prefix, then per
// UTF-16 code unit of the key a-z uppercased, A-Z and 0-9 kept and anything
// else an underscore. A character outside the BMP is two units, so two
// underscores.
func overrideName(flagKey string) string {
	var out strings.Builder
	out.WriteString(overridePrefix)
	for _, cp := range jsonval.CodePoints(flagKey) {
		switch {
		case cp >= 'a' && cp <= 'z':
			out.WriteRune(cp - 'a' + 'A')
		case cp >= 'A' && cp <= 'Z', cp >= '0' && cp <= '9':
			out.WriteRune(cp)
		case cp > 0xFFFF:
			out.WriteString("__")
		default:
			out.WriteByte('_')
		}
	}
	return out.String()
}

// parseOverride is the value a variable sets: its text as JSON, or the text
// itself when it is not JSON. A leading U+FEFF is not JSON (jsonval.Read would
// skip it), so that text is a string too.
func parseOverride(text string) jsonval.Value {
	if strings.HasPrefix(text, "\ufeff") {
		return jsonval.String(text)
	}
	value, err := jsonval.Read(strings.NewReader(text), maxRulesetDepth)
	if err != nil {
		return jsonval.String(text)
	}
	return value
}

// readOverrides is every variable in env whose name is the prefix and more,
// parsed, by name.
func readOverrides(env map[string]string) map[string]jsonval.Value {
	out := map[string]jsonval.Value{}
	for name, text := range env {
		if len(name) > len(overridePrefix) && strings.HasPrefix(name, overridePrefix) {
			out[name] = parseOverride(text)
		}
	}
	return out
}

// processEnv is the process environment as a map.
func processEnv() map[string]string {
	out := map[string]string{}
	for _, pair := range os.Environ() {
		if name, value, ok := strings.Cut(pair, "="); ok {
			out[name] = value
		}
	}
	return out
}

// startOverrides reads the overrides once: none when enabled is false, else
// from env or, when env is nil, the process environment. When there are any,
// one warning names the variables, never a value; a panic in it is ignored.
func startOverrides(enabled bool, env map[string]string, onWarning func(string)) map[string]jsonval.Value {
	if !enabled {
		return nil
	}
	if env == nil {
		env = processEnv()
	}
	overrides := readOverrides(env)
	if len(overrides) == 0 {
		return nil
	}
	names := make([]string, 0, len(overrides))
	for name := range overrides {
		names = append(names, name)
	}
	sort.Strings(names)
	warn(overrideMessage+strings.Join(names, ", "), onWarning)
	return overrides
}

func warn(message string, onWarning func(string)) {
	defer func() { _ = recover() }()
	if onWarning == nil {
		_, _ = fmt.Fprintln(os.Stderr, message)
		return
	}
	onWarning(message)
}
