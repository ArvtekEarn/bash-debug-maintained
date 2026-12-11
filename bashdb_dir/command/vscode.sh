# -*- shell-script -*-
# vscode.sh - machine-readable variable listing for Bash Debug (Maintained).
#
#   Copyright (C) 2026 ArvtekEarn
#
#   This program is free software; you can redistribute it and/or
#   modify it under the terms of the GNU General Public License as
#   published by the Free Software Foundation; either version 2, or
#   (at your option) any later version.
#
#   This program is distributed in the hope that it will be useful,
#   but WITHOUT ANY WARRANTY; without even the implied warranty of
#   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
#   General Public License for more details.

_Dbg_help_add vsvars \
'**vsvars** [*max-elements*]

Machine-readable list of the debugged program'"'"'s variables, one per line:

  @@vsv<TAB>V<TAB>name<TAB>attributes<TAB>value          scalar
  @@vsv<TAB>E<TAB>name<TAB>key<TAB>value                 array element
  @@vsv<TAB>P<TAB>index<TAB>-<TAB>value                  positional argument

Values escape backslash, newline, tab and carriage return as \\ \n \t \r.
Used by the VS Code front end to fill the Variables panel.'

# Escape a value onto one line. Result in _Dbg_vsv_out.
_Dbg_vsv_esc() {
    _Dbg_vsv_out=$1
    _Dbg_vsv_out=${_Dbg_vsv_out//\\/\\\\}
    _Dbg_vsv_out=${_Dbg_vsv_out//$'\n'/\\n}
    _Dbg_vsv_out=${_Dbg_vsv_out//$'\t'/\\t}
    _Dbg_vsv_out=${_Dbg_vsv_out//$'\r'/\\r}
    if (( ${#_Dbg_vsv_out} > 4000 )); then
        _Dbg_vsv_out="${_Dbg_vsv_out:0:4000}..."
    fi
}

# Print one line as is (_Dbg_msg uses echo -e, which would undo the escapes).
_Dbg_vsv_emit() {
    if [[ -n $_Dbg_tty ]] && [[ $_Dbg_tty != '&1' ]] ; then
        builtin printf '%s\n' "$1" >>$_Dbg_tty
    else
        builtin printf '%s\n' "$1"
    fi
}

_Dbg_do_vsvars() {
    typeset -i _Dbg_vsv_max=${1:-200}
    typeset _Dbg_vsv_name _Dbg_vsv_attr _Dbg_vsv_key _Dbg_vsv_out _Dbg_vsv_line
    typeset -a _Dbg_vsv_keys
    typeset -i _Dbg_vsv_i
    typeset _Dbg_vsv_T=$'\t'
    for _Dbg_vsv_name in $(compgen -v); do
        case $_Dbg_vsv_name in
            _Dbg_*|_|_resteglob|_seteglob|add_command|int_pat|last_next_step_cmd|full_filename|fullname|source_file|OPTLIND|OPTLPENDING|BASH_ARGC|BASH_ARGV|BASH_LINENO|BASH_SOURCE|BASH_COMMAND|FUNCNAME|PIPESTATUS|LINENO|RANDOM|SRANDOM|EPOCHREALTIME|EPOCHSECONDS|SECONDS|BASHPID|COMP_*|COLUMNS|LINES|IFS|PS4) continue ;;
        esac
        if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
            _Dbg_vsv_attr=${!_Dbg_vsv_name@a}
        else
            _Dbg_vsv_attr=$(declare -p "$_Dbg_vsv_name" 2>/dev/null)
            _Dbg_vsv_attr=${_Dbg_vsv_attr#declare -}
            _Dbg_vsv_attr=${_Dbg_vsv_attr%% *}
            [[ $_Dbg_vsv_attr == - ]] && _Dbg_vsv_attr=''
        fi
        if [[ $_Dbg_vsv_attr == *[aA]* ]]; then
            eval "_Dbg_vsv_keys=(\"\${!${_Dbg_vsv_name}[@]}\")"
            _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}V${_Dbg_vsv_T}${_Dbg_vsv_name}${_Dbg_vsv_T}${_Dbg_vsv_attr}${_Dbg_vsv_T}${#_Dbg_vsv_keys[@]}"
            _Dbg_vsv_i=0
            for _Dbg_vsv_key in "${_Dbg_vsv_keys[@]}"; do
                (( _Dbg_vsv_i++ >= _Dbg_vsv_max )) && break
                eval "_Dbg_vsv_line=\${${_Dbg_vsv_name}[\"\$_Dbg_vsv_key\"]}"
                _Dbg_vsv_esc "$_Dbg_vsv_line"; _Dbg_vsv_line=$_Dbg_vsv_out
                _Dbg_vsv_esc "$_Dbg_vsv_key"
                _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}E${_Dbg_vsv_T}${_Dbg_vsv_name}${_Dbg_vsv_T}${_Dbg_vsv_out}${_Dbg_vsv_T}${_Dbg_vsv_line}"
            done
        else
            _Dbg_vsv_esc "${!_Dbg_vsv_name}"
            _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}V${_Dbg_vsv_T}${_Dbg_vsv_name}${_Dbg_vsv_T}${_Dbg_vsv_attr}${_Dbg_vsv_T}${_Dbg_vsv_out}"
        fi
    done
    # Positional arguments of the debugged program (bashdb keeps them in _Dbg_arg, 1-based).
    for (( _Dbg_vsv_i=1; _Dbg_vsv_i <= ${#_Dbg_arg[@]}; _Dbg_vsv_i++ )); do
        _Dbg_vsv_esc "${_Dbg_arg[$_Dbg_vsv_i]}"
        _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}P${_Dbg_vsv_T}${_Dbg_vsv_i}${_Dbg_vsv_T}-${_Dbg_vsv_T}${_Dbg_vsv_out}"
    done
    return 0
}

_Dbg_help_add vsset \
'**vsset** *name* *key-hex* *value-hex*

Set a variable of the debugged program (key-hex is "-" for a scalar). Key and value
are hex-encoded UTF-8 so that no quoting survives the command reader. Prints
"@@vsv<TAB>OK" or "@@vsv<TAB>ERR<TAB>message".'

# Decode hex (e.g. 616263) into _Dbg_vsv_out.
_Dbg_vsv_unhex() {
    typeset _Dbg_vsv_h=$1 _Dbg_vsv_s=''
    typeset -i _Dbg_vsv_j
    for (( _Dbg_vsv_j=0; _Dbg_vsv_j < ${#_Dbg_vsv_h}; _Dbg_vsv_j+=2 )); do
        _Dbg_vsv_s+="\\x${_Dbg_vsv_h:_Dbg_vsv_j:2}"
    done
    builtin printf -v _Dbg_vsv_out '%b' "$_Dbg_vsv_s"
}

_Dbg_do_vsset() {
    typeset _Dbg_vsv_name=$1 _Dbg_vsv_out _Dbg_vsv_target _Dbg_vsv_value _Dbg_vsv_err
    typeset _Dbg_vsv_T=$'\t'
    if [[ ! $_Dbg_vsv_name =~ ^[A-Za-z_][A-Za-z0-9_]*$ || ! $2 =~ ^(-|[0-9a-fA-F]*)$ || ! $3 =~ ^[0-9a-fA-F]*$ ]]; then
        _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}ERR${_Dbg_vsv_T}invalid name"
        return 0
    fi
    _Dbg_vsv_unhex "$3"; _Dbg_vsv_value=$_Dbg_vsv_out
    _Dbg_vsv_target=$_Dbg_vsv_name
    if [[ $2 != - ]]; then
        _Dbg_vsv_unhex "$2"
        _Dbg_vsv_target="${_Dbg_vsv_name}[${_Dbg_vsv_out}]"
    fi
    if _Dbg_vsv_err=$( { builtin printf -v "$_Dbg_vsv_target" '%s' "$_Dbg_vsv_value"; } 2>&1 ) && [[ -z $_Dbg_vsv_err ]]; then
        builtin printf -v "$_Dbg_vsv_target" '%s' "$_Dbg_vsv_value"
        _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}OK"
    else
        _Dbg_vsv_esc "${_Dbg_vsv_err##*: }"
        _Dbg_vsv_emit "@@vsv${_Dbg_vsv_T}ERR${_Dbg_vsv_T}${_Dbg_vsv_out}"
    fi
    return 0
}
