package jsonval

// Equal reports whether two values are the same JSON: numbers by IEEE-754
// value (so 1.0 equals 1 and -0 equals 0), strings by their bytes, arrays in
// order, objects by the same names with equal members, and no value of one
// type equal to a value of another (true is not 1).
func Equal(a, b Value) bool {
	switch left := a.(type) {
	case Null:
		_, ok := b.(Null)
		return ok
	case Bool:
		right, ok := b.(Bool)
		return ok && left == right
	case Number:
		right, ok := b.(Number)
		return ok && float64(left) == float64(right)
	case String:
		right, ok := b.(String)
		return ok && left == right
	case Array:
		right, ok := b.(Array)
		if !ok || len(left) != len(right) {
			return false
		}
		for i := range left {
			if !Equal(left[i], right[i]) {
				return false
			}
		}
		return true
	case Object:
		right, ok := b.(Object)
		if !ok || len(left) != len(right) {
			return false
		}
		for name, member := range left {
			other, found := right[name]
			if !found || !Equal(member, other) {
				return false
			}
		}
		return true
	}
	return false
}
